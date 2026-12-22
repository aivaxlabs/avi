#include <windows.h>
#include <roapi.h>
#include <UIAutomation.h>
#include <wrl/client.h>
#include <node_api.h>
#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <string>
#include <vector>

using Microsoft::WRL::ComPtr;

napi_value CaptureWindow(napi_env env, HWND window);
bool CaptureSupported();
void CloseCapture();

namespace {
using Element = ComPtr<IUIAutomationElement>;
struct Target {
    HWND window;
    DWORD pid;
    Element element;
    CONTROLTYPEID type;
    std::wstring name;
};

struct Desktop {
    ComPtr<IUIAutomation> automation;
    std::vector<Target> elements;
};

void Check(bool ok, const char* error) {
    if (!ok) throw std::runtime_error(error);
}

napi_value Object(napi_env env) {
    napi_value result;
    Check(napi_create_object(env, &result) == napi_ok, "Object allocation failed.");
    return result;
}

void Set(napi_env env, napi_value object, const char* key, napi_value value) {
    Check(napi_set_named_property(env, object, key, value) == napi_ok, "Could not encode result.");
}

napi_value Boolean(napi_env env, bool value) {
    napi_value result;
    Check(napi_get_boolean(env, value, &result) == napi_ok, "Boolean conversion failed.");
    return result;
}

napi_value Text(napi_env env, const std::wstring& value) {
    napi_value result;
    Check(napi_create_string_utf16(env, reinterpret_cast<const char16_t*>(value.data()),
        value.size(), &result) == napi_ok, "Text conversion failed.");
    return result;
}

std::wstring ReadText(napi_env env, napi_value value) {
    size_t length = 0;
    Check(napi_get_value_string_utf16(env, value, nullptr, 0, &length) == napi_ok && length <= 8192,
        "Expected a string up to 8192 characters.");
    std::u16string data(length + 1, 0);
    Check(napi_get_value_string_utf16(env, value, data.data(), data.size(), &length) == napi_ok,
        "Invalid string.");
    Check(data.find(u'\0') == length, "Embedded null character.");
    return std::wstring(reinterpret_cast<const wchar_t*>(data.data()), length);
}

uintptr_t Number(napi_env env, napi_value value) {
    double number = 0;
    Check(napi_get_value_double(env, value, &number) == napi_ok && number >= 0 &&
        number <= 9007199254740991.0 && std::floor(number) == number, "Invalid identifier.");
    return static_cast<uintptr_t>(number);
}

void Verify(HWND window, DWORD pid) {
    DWORD actual = 0;
    Check(window && pid && GetWindowThreadProcessId(window, &actual) && actual == pid &&
        GetAncestor(window, GA_ROOT) == window && IsWindowVisible(window) && !IsIconic(window),
        "Window changed or is not visible. Inspect windows again.");
}

std::wstring Role(CONTROLTYPEID type) {
    switch (type) {
        case UIA_ButtonControlTypeId: return L"button";
        case UIA_CheckBoxControlTypeId: return L"checkbox";
        case UIA_ComboBoxControlTypeId: return L"combobox";
        case UIA_DocumentControlTypeId: return L"document";
        case UIA_EditControlTypeId: return L"textbox";
        case UIA_HyperlinkControlTypeId: return L"link";
        case UIA_ListControlTypeId: return L"list";
        case UIA_ListItemControlTypeId: return L"listitem";
        case UIA_MenuItemControlTypeId: return L"menuitem";
        case UIA_RadioButtonControlTypeId: return L"radio";
        case UIA_TabItemControlTypeId: return L"tab";
        case UIA_TextControlTypeId: return L"text";
        case UIA_TreeItemControlTypeId: return L"treeitem";
        default: return L"control-" + std::to_wstring(type);
    }
}

std::wstring Name(IUIAutomationElement* element, bool cached) {
    BSTR name = nullptr;
    const HRESULT status = cached ? element->get_CachedName(&name) : element->get_CurrentName(&name);
    Check(SUCCEEDED(status), "Element name unavailable. Refresh the snapshot.");
    std::wstring result(name ? name : L"", SysStringLen(name));
    SysFreeString(name);
    return result;
}

napi_value Snapshot(napi_env env, Desktop& desktop, HWND window, DWORD pid) {
    desktop.elements.clear();
    auto& automation = desktop.automation;
    Check(automation.Get() != nullptr, "Windows UI Automation unavailable.");
    Element root;
    ComPtr<IUIAutomationCondition> condition;
    ComPtr<IUIAutomationCacheRequest> cache;
    Check(SUCCEEDED(automation->ElementFromHandle(window, &root)) && root &&
        SUCCEEDED(automation->get_ControlViewCondition(&condition)) && condition &&
        SUCCEEDED(automation->CreateCacheRequest(&cache)) && cache, "Window does not expose UI Automation.");
    for (auto property : { UIA_ControlTypePropertyId, UIA_NamePropertyId, UIA_IsEnabledPropertyId,
            UIA_IsPasswordPropertyId, UIA_IsOffscreenPropertyId }) {
        Check(SUCCEEDED(cache->AddProperty(property)), "Cannot cache UI Automation properties.");
    }
    ComPtr<IUIAutomationElementArray> children;
    int count = 0;
    Check(SUCCEEDED(root->FindAllBuildCache(TreeScope_Descendants, condition.Get(), cache.Get(), &children)) &&
        children && SUCCEEDED(children->get_Length(&count)), "Could not observe window controls.");
    Verify(window, pid);
    napi_value elements;
    Check(napi_create_array(env, &elements) == napi_ok, "Array allocation failed.");
    bool truncated = false;
    for (int index = 0; index < count; ++index) {
        if (desktop.elements.size() >= 200) {
            truncated = true;
            break;
        }
        Element element;
        BOOL password, offscreen, enabled;
        CONTROLTYPEID type;
        if (FAILED(children->GetElement(index, &element)) || !element ||
            FAILED(element->get_CachedIsPassword(&password)) || password ||
            FAILED(element->get_CachedIsOffscreen(&offscreen)) || offscreen ||
            FAILED(element->get_CachedIsEnabled(&enabled)) || FAILED(element->get_CachedControlType(&type))) continue;
        auto name = Name(element.Get(), true);
        auto item = Object(env);
        Set(env, item, "role", Text(env, Role(type)));
        Set(env, item, "name", Text(env, name.substr(0, 256)));
        Set(env, item, "enabled", Boolean(env, enabled != FALSE));
        Set(env, item, "shortened", Boolean(env, name.size() > 256));
        Check(napi_set_element(env, elements, static_cast<uint32_t>(desktop.elements.size()), item) == napi_ok,
            "Cannot append element.");
        desktop.elements.push_back({ window, pid, element, type, std::move(name) });
    }
    auto result = Object(env);
    Set(env, result, "elements", elements);
    Set(env, result, "truncated", Boolean(env, truncated));
    return result;
}

void Act(Desktop& desktop, HWND window, DWORD pid, size_t index, bool fill, const std::wstring& text) {
    Check(index < desktop.elements.size(), "Unknown element. Refresh the snapshot.");
    auto target = desktop.elements[index];
    desktop.elements.clear();
    auto& element = target.element;
    BOOL enabled, password, offscreen;
    CONTROLTYPEID type;
    Check(window == target.window && pid == target.pid &&
        SUCCEEDED(element->get_CurrentIsEnabled(&enabled)) && enabled &&
        SUCCEEDED(element->get_CurrentIsPassword(&password)) && !password &&
        SUCCEEDED(element->get_CurrentIsOffscreen(&offscreen)) && !offscreen &&
        SUCCEEDED(element->get_CurrentControlType(&type)) && type == target.type &&
        Name(element.Get(), false) == target.name, "Stale or unavailable control. Refresh the snapshot.");
    Element root;
    ComPtr<IUIAutomationTreeWalker> walker;
    Check(SUCCEEDED(desktop.automation->ElementFromHandle(window, &root)) && root &&
        SUCCEEDED(desktop.automation->get_RawViewWalker(&walker)) && walker, "Window unavailable.");
    Element current = element;
    BOOL belongs = FALSE;
    for (int depth = 0; depth < 64 && current; ++depth) {
        Check(SUCCEEDED(desktop.automation->CompareElements(root.Get(), current.Get(), &belongs)), "Stale target.");
        if (belongs) break;
        Element parent;
        Check(SUCCEEDED(walker->GetParentElement(current.Get(), &parent)), "Control detached.");
        current = parent;
    }
    Check(belongs != FALSE, "Control no longer belongs to the observed window.");
    if (fill) {
        ComPtr<IUIAutomationValuePattern> value;
        BOOL readOnly;
        Check(SUCCEEDED(element->GetCurrentPatternAs(UIA_ValuePatternId, IID_PPV_ARGS(&value))) && value &&
            SUCCEEDED(value->get_CurrentIsReadOnly(&readOnly)) && !readOnly, "Control has no writable Value pattern.");
        Verify(window, pid);
        BSTR input = SysAllocStringLen(text.data(), static_cast<UINT>(text.size()));
        Check(input != nullptr, "Cannot allocate input string.");
        const HRESULT status = value->SetValue(input);
        SysFreeString(input);
        Check(SUCCEEDED(status), "SetValue failed. Observe before retrying.");
    } else {
        ComPtr<IUIAutomationInvokePattern> invoke;
        Check(SUCCEEDED(element->GetCurrentPatternAs(UIA_InvokePatternId, IID_PPV_ARGS(&invoke))) && invoke,
            "Control has no Invoke pattern. Inspect visually.");
        Verify(window, pid);
        Check(SUCCEEDED(invoke->Invoke()), "Invoke failed. Observe before retrying.");
    }
}

napi_value Dispatch(napi_env env, napi_callback_info info) {
    try {
        napi_value args[5]{};
        size_t count = 5;
        void* context = nullptr;
        Check(napi_get_cb_info(env, info, &count, args, nullptr, &context) == napi_ok && count >= 1,
            "Missing native operation.");
        auto& desktop = *static_cast<Desktop*>(context);
        auto operation = ReadText(env, args[0]);
        if (operation == L"capabilities") {
            auto result = Object(env);
            Set(env, result, "accessibility", Boolean(env, desktop.automation.Get() != nullptr));
            Set(env, result, "windowCapture", Boolean(env, CaptureSupported()));
            return result;
        }
        if (operation == L"closeCapture") {
            CloseCapture();
            return Boolean(env, true);
        }
        Check(count >= 3, "Missing window target.");
        const auto window = reinterpret_cast<HWND>(Number(env, args[1]));
        const auto pid = static_cast<DWORD>(Number(env, args[2]));
        Verify(window, pid);
        if (operation == L"snapshot") return Snapshot(env, desktop, window, pid);
        if (operation == L"capture") return CaptureWindow(env, window);
        if (operation == L"focus") {
            if (GetForegroundWindow() != window) SetForegroundWindow(window);
            Check(GetForegroundWindow() == window, "Windows denied foreground activation.");
        } else if (operation == L"foreground") {
            Check(GetForegroundWindow() == window, "Window is not in the foreground.");
        } else {
            Check((operation == L"click" && count >= 4) || (operation == L"fill" && count == 5),
                "Unsupported native operation.");
            Act(desktop, window, pid, Number(env, args[3]), operation == L"fill",
                operation == L"fill" ? ReadText(env, args[4]) : L"");
        }
        return Boolean(env, true);
    } catch (const std::exception& error) {
        napi_throw_error(env, nullptr, error.what());
        return nullptr;
    } catch (...) {
        napi_throw_error(env, nullptr, "Windows automation failed.");
        return nullptr;
    }
}

napi_value Initialize(napi_env env, napi_value exports) {
    if (FAILED(RoInitialize(RO_INIT_MULTITHREADED))) {
        napi_throw_error(env, nullptr, "Cannot initialize Windows automation apartment.");
        return nullptr;
    }
    auto desktop = new Desktop();
    CoCreateInstance(CLSID_CUIAutomation8, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&desktop->automation));
    napi_add_env_cleanup_hook(env, [](void* context) {
        CloseCapture();
        delete static_cast<Desktop*>(context);
        RoUninitialize();
    }, desktop);
    napi_value dispatch;
    napi_create_function(env, "dispatch", NAPI_AUTO_LENGTH, Dispatch, desktop, &dispatch);
    napi_set_named_property(env, exports, "dispatch", dispatch);
    return exports;
}
}

NAPI_MODULE(avi_computer, Initialize)
