#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <reshade.hpp>
#include <atomic>
#include <cwchar>
#include <cstdio>

extern "C" {
__declspec(dllexport) const char *NAME = "FrameWarp NGX compatibility";
__declspec(dllexport) const char *DESCRIPTION = "Local Cyberpunk DLSS 5 startup workaround. Keeps existing game NGX libraries resident until exit.";
}

namespace {
struct Library {
    const wchar_t *name;
    wchar_t path[MAX_PATH]{};
    std::atomic<HMODULE> held{nullptr};
};
Library libs[] = { {L"nvngx_dlss.dll"}, {L"nvngx_dlssd.dll"}, {L"nvngx_latewarp.dll"} };

bool configure() {
    wchar_t dir[MAX_PATH]{};
    const auto n = GetModuleFileNameW(nullptr,dir,MAX_PATH);
    if (!n || n >= MAX_PATH) return false;
    auto slash = wcsrchr(dir,L'\\');
    if (!slash || _wcsicmp(slash+1,L"Cyberpunk2077.exe")) return false;
    slash[1] = 0;
    for (auto name : {L"renodx-dlss5.addon64",L"FrameWarp.addon64"}) {
        wchar_t path[MAX_PATH]{};
        if (_snwprintf_s(path,_TRUNCATE,L"%ls%ls",dir,name)<0) return false;
        DWORD a=GetFileAttributesW(path);
        if (a==INVALID_FILE_ATTRIBUTES || (a & FILE_ATTRIBUTE_DIRECTORY)) return false;
    }
    for (auto &lib : libs)
        if (_snwprintf_s(lib.path,_TRUNCATE,L"%ls%ls",dir,lib.name)<0) return false;
    return true;
}

void retain(const char *stage, bool report=false) {
    unsigned count = 0;
    for (auto &lib : libs) {
        if (!lib.held.load()) {
            HMODULE module=nullptr;
            // Only reference already mapped game copies. Do not load an absent DLL.
            // Keep one reference until process exit, including during add-on shutdown.
            if (!GetModuleHandleExW(0,lib.path,&module)) continue;
            HMODULE expected=nullptr;
            if (!lib.held.compare_exchange_strong(expected,module)) {
                FreeLibrary(module);
            } else {
                char line[200];
                sprintf_s(line,"Retained %ls at %p during %s",lib.name,static_cast<void *>(module),stage);
                reshade::log::message(reshade::log::level::info,line);
            }
        }
        ++count;
    }
    if (report) {
        char line[160];
        sprintf_s(line,"%s: holding %u/3 local NGX libraries until game exit",stage,count);
        reshade::log::message(reshade::log::level::info,line);
    }
}
void device(reshade::api::device *) { retain("device",true); }
void queue(reshade::api::command_queue *) { retain("queue"); }
void swapchain(reshade::api::swapchain *,bool resize) { if (!resize) retain("swapchain",true); }
void runtime(reshade::api::effect_runtime *) { retain("runtime",true); }
}

extern "C" __declspec(dllexport) bool AddonInit(HMODULE self, HMODULE host) {
    if (!configure() || !reshade::register_addon(self,host)) return false;
    retain("add-on startup",true);
    reshade::register_event<reshade::addon_event::init_device>(device);
    reshade::register_event<reshade::addon_event::init_command_queue>(queue);
    reshade::register_event<reshade::addon_event::init_swapchain>(swapchain);
    reshade::register_event<reshade::addon_event::init_effect_runtime>(runtime);
    return true;
}
extern "C" __declspec(dllexport) void AddonUninit(HMODULE self, HMODULE host) {
    reshade::unregister_addon(self,host);
}
