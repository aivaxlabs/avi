#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <d3d11_4.h>
#include <windows.graphics.capture.interop.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <node_api.h>

#include <chrono>
#include <cstring>
#include <memory>
#include <stdexcept>

namespace {
using namespace std::chrono_literals;
using namespace winrt::Windows::Graphics::Capture;
using winrt::Windows::Graphics::SizeInt32;
using winrt::Windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
using winrt::Windows::Graphics::DirectX::DirectXPixelFormat;
using Clock = std::chrono::steady_clock;
constexpr auto cacheLifetime = 1500ms;
constexpr auto frameTimeout = 1500ms;
constexpr auto captureFormat = DirectXPixelFormat::B8G8R8A8UIntNormalized;

void CheckSize(SizeInt32 size) {
    constexpr int maxEdge = 8192;
    constexpr int maxPixels = 16 * 1024 * 1024;
    if (size.Width <= 0 || size.Height <= 0 || size.Width > maxEdge || size.Height > maxEdge ||
        size.Width * size.Height > maxPixels) {
        throw std::runtime_error("Window size is outside the capture limits.");
    }
}

// 2026-12-20: WGC timestamps use QPC in 100 ns units. Split whole seconds to avoid overflow on long uptimes.
winrt::Windows::Foundation::TimeSpan RequestTime() {
    LARGE_INTEGER counter, frequency;
    winrt::check_bool(QueryPerformanceFrequency(&frequency));
    winrt::check_bool(QueryPerformanceCounter(&counter));
    constexpr long long ticksPerSecond = 10'000'000;
    return winrt::Windows::Foundation::TimeSpan{
        counter.QuadPart / frequency.QuadPart * ticksPerSecond +
        counter.QuadPart % frequency.QuadPart * ticksPerSecond / frequency.QuadPart
    };
}

void CheckNode(napi_status status) {
    if (status != napi_ok) {
        throw std::runtime_error("Could not create the window capture result.");
    }
}

template<typename T>
void CloseResource(T& resource) noexcept {
    if (resource) {
        try {
            resource.Close();
        } catch (...) {
            // 2026-12-20: A disconnected capture target must not prevent teardown of the other resources.
        }
        resource = nullptr;
    }
}

struct WindowCapture {
    HWND window;
    Clock::time_point expires;
    winrt::com_ptr<ID3D11Device> device;
    winrt::com_ptr<ID3D11DeviceContext> context;
    winrt::com_ptr<ID3D11Texture2D> staging;
    IDirect3DDevice graphicsDevice{nullptr};
    GraphicsCaptureItem item{nullptr};
    Direct3D11CaptureFramePool pool{nullptr};
    GraphicsCaptureSession session{nullptr};
    Direct3D11CaptureFramePool::FrameArrived_revoker subscription;
    std::shared_ptr<winrt::handle> arrived;
    SizeInt32 size{};

    explicit WindowCapture(HWND target) : window(target) {
        auto factory = winrt::get_activation_factory<GraphicsCaptureItem, IGraphicsCaptureItemInterop>();
        winrt::check_hresult(factory->CreateForWindow(
            target, winrt::guid_of<GraphicsCaptureItem>(), winrt::put_abi(item)));
        size = item.Size();
        CheckSize(size);

        winrt::check_hresult(D3D11CreateDevice(
            nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            nullptr, 0, D3D11_SDK_VERSION, device.put(), nullptr, context.put()));
        context.as<ID3D11Multithread>()->SetMultithreadProtected(TRUE);
        auto dxgi = device.as<IDXGIDevice>();
        winrt::com_ptr<IInspectable> inspectable;
        winrt::check_hresult(CreateDirect3D11DeviceFromDXGIDevice(dxgi.get(), inspectable.put()));
        graphicsDevice = inspectable.as<IDirect3DDevice>();
    }

    void StopSession() noexcept {
        subscription.revoke();
        CloseResource(session);
        CloseResource(pool);
    }

    ~WindowCapture() {
        StopSession();
        CloseResource(graphicsDevice);
    }

    void StartSession() {
        winrt::handle signal{CreateEventW(nullptr, FALSE, FALSE, nullptr)};
        winrt::check_bool(static_cast<bool>(signal));
        arrived = std::make_shared<winrt::handle>(std::move(signal));
        pool = Direct3D11CaptureFramePool::CreateFreeThreaded(graphicsDevice, captureFormat, 2, size);
        // 2026-12-20: Revocation does not join in-flight callbacks. Each retains only its own event, never this or env.
        subscription = pool.FrameArrived(winrt::auto_revoke, [event = arrived](auto const&, auto const&) noexcept {
            SetEvent(event->get());
        });
        session = pool.CreateCaptureSession(item);
        session.StartCapture();
    }

    Direct3D11CaptureFrame NextFrame() {
        const auto requested = RequestTime();
        const auto deadline = Clock::now() + frameTimeout;
        auto waitUntil = deadline;
        if (session) {
            // 2026-12-20: An unchanged window may stop producing frames. Restart WGC once rather than return stale pixels.
            waitUntil = Clock::now() + 100ms;
        } else {
            StartSession();
        }

        while (Clock::now() < deadline) {
            auto frame = pool.TryGetNextFrame();
            if (!frame) {
                const auto remaining = std::chrono::ceil<std::chrono::milliseconds>(waitUntil - Clock::now());
                if (remaining <= 0ms) {
                    if (waitUntil == deadline) {
                        break;
                    }
                    StopSession();
                    StartSession();
                    waitUntil = deadline;
                    continue;
                }
                if (WaitForSingleObject(arrived->get(), static_cast<DWORD>(remaining.count())) == WAIT_FAILED) {
                    throw std::runtime_error("Window capture event wait failed.");
                }
                continue;
            }
            if (frame.SystemRelativeTime() < requested) {
                frame.Close();
                continue;
            }
            const auto content = frame.ContentSize();
            CheckSize(content);
            if (content == size) {
                return frame;
            }
            frame.Close();
            staging = nullptr;
            size = content;
            pool.Recreate(graphicsDevice, captureFormat, 2, size);
        }
        throw std::runtime_error("Timed out waiting for a fresh window frame.");
    }

    void CopyFrame(Direct3D11CaptureFrame const& frame) {
        using Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess;
        auto access = frame.Surface().as<IDirect3DDxgiInterfaceAccess>();
        winrt::com_ptr<ID3D11Texture2D> source;
        winrt::check_hresult(access->GetInterface(IID_PPV_ARGS(source.put())));
        D3D11_TEXTURE2D_DESC description{};
        source->GetDesc(&description);
        if (description.Format != DXGI_FORMAT_B8G8R8A8_UNORM ||
            description.Width != static_cast<UINT>(size.Width) || description.Height != static_cast<UINT>(size.Height) ||
            description.SampleDesc.Count != 1 || description.MipLevels != 1 || description.ArraySize != 1) {
            throw std::runtime_error("Unexpected window capture surface.");
        }
        if (!staging) {
            description.Usage = D3D11_USAGE_STAGING;
            description.BindFlags = 0;
            description.MiscFlags = 0;
            description.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
            winrt::check_hresult(device->CreateTexture2D(&description, nullptr, staging.put()));
        }
        context->CopyResource(staging.get(), source.get());
    }

    napi_value ReadPixels(napi_env env) {
        auto frame = NextFrame();
        CopyFrame(frame);
        frame.Close();

        const size_t rowBytes = static_cast<size_t>(size.Width) * 4;
        void* pixels = nullptr;
        napi_value data;
        CheckNode(napi_create_buffer(env, rowBytes * size.Height, &pixels, &data));
        D3D11_MAPPED_SUBRESOURCE mapped{};
        winrt::check_hresult(context->Map(staging.get(), 0, D3D11_MAP_READ, 0, &mapped));
        if (!mapped.pData || mapped.RowPitch < rowBytes) {
            context->Unmap(staging.get(), 0);
            throw std::runtime_error("Invalid window capture row stride.");
        }
        for (int row = 0; row < size.Height; ++row) {
            auto source = static_cast<const BYTE*>(mapped.pData) + static_cast<size_t>(row) * mapped.RowPitch;
            std::memcpy(static_cast<BYTE*>(pixels) + row * rowBytes, source, rowBytes);
        }
        context->Unmap(staging.get(), 0);

        napi_value result, width, height;
        CheckNode(napi_create_object(env, &result));
        CheckNode(napi_create_int32(env, size.Width, &width));
        CheckNode(napi_create_int32(env, size.Height, &height));
        CheckNode(napi_set_named_property(env, result, "width", width));
        CheckNode(napi_set_named_property(env, result, "height", height));
        CheckNode(napi_set_named_property(env, result, "data", data));
        return result;
    }
};

// 2026-12-20: The owning MTA thread calls CloseCapture on idle and before RoUninitialize.
thread_local std::unique_ptr<WindowCapture> cached;
}

bool CaptureSupported() {
    try {
        return GraphicsCaptureSession::IsSupported() &&
            winrt::try_get_activation_factory<GraphicsCaptureItem, IGraphicsCaptureItemInterop>() != nullptr;
    } catch (...) {
        return false;
    }
}

void CloseCapture() {
    cached.reset();
}

napi_value CaptureWindow(napi_env env, HWND window) {
    try {
        auto capture = std::move(cached);
        if (!capture || capture->window != window || Clock::now() >= capture->expires) {
            capture.reset();
            if (!CaptureSupported()) {
                throw std::runtime_error("Windows Graphics Capture is unavailable.");
            }
            capture = std::make_unique<WindowCapture>(window);
        }
        auto result = capture->ReadPixels(env);
        capture->expires = Clock::now() + cacheLifetime;
        cached = std::move(capture);
        return result;
    } catch (const std::runtime_error&) {
        throw;
    } catch (...) {
        throw std::runtime_error("Window capture failed in Windows Graphics Capture or Direct3D 11.");
    }
}
