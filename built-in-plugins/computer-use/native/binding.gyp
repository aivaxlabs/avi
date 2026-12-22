{
  "targets": [
    {
      "target_name": "avi_computer",
      "sources": ["windows/automation.cpp", "windows/capture.cpp"],
      "defines": ["NAPI_VERSION=9", "UNICODE", "_UNICODE"],
      "msvs_settings": {
        "VCCLCompilerTool": {
          "ExceptionHandling": 1,
          "AdditionalOptions": ["/std:c++20", "/utf-8", "/bigobj"]
        }
      },
      "libraries": [
        "d3d11.lib",
        "dxgi.lib",
        "windowsapp.lib",
        "user32.lib",
        "ole32.lib",
        "oleaut32.lib",
        "uiautomationcore.lib",
        "runtimeobject.lib",
        "dwmapi.lib",
        "gdi32.lib",
        "uuid.lib"
      ]
    }
  ]
}
