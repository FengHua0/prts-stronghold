// Single-window capture for the Windows viewport watcher. The caller owns the
// target identity, samples on demand and never receives a monitor surface.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <dwmapi.h>
#include <d3d11.h>
#include <windows.graphics.capture.interop.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <memory>
#include <mutex>
#include <utility>

namespace {
using namespace winrt;
using namespace winrt::Windows::Graphics;
using namespace winrt::Windows::Graphics::Capture;
using namespace winrt::Windows::Graphics::DirectX;
using namespace winrt::Windows::Graphics::DirectX::Direct3D11;

bool valid(HWND hwnd, DWORD owner) {
    DWORD pid = 0;
    return owner && GetWindowThreadProcessId(hwnd, &pid) && pid == owner &&
        IsWindowVisible(hwnd) && !IsIconic(hwnd);
}

// Each new frame pool has its own mailbox. In-flight callbacks can never
// publish into a replacement session after a resize, client change or stop.
struct Mailbox {
    std::mutex guard;
    Direct3D11CaptureFrame latest{ nullptr };
    void offer(Direct3D11CaptureFramePool const& pool) {
        std::lock_guard lock(guard);
        while (auto next = pool.TryGetNextFrame()) latest = std::move(next);
    }
    Direct3D11CaptureFrame take() {
        std::lock_guard lock(guard);
        return std::exchange(latest, nullptr);
    }
};

struct WindowSession {
    HWND hwnd;
    DWORD pid;
    com_ptr<ID3D11Device> device;
    com_ptr<ID3D11DeviceContext> context;
    com_ptr<ID3D11Texture2D> staging;
    GraphicsCaptureItem item{ nullptr };
    Direct3D11CaptureFramePool pool{ nullptr };
    GraphicsCaptureSession session{ nullptr };
    event_token token{};
    std::shared_ptr<Mailbox> queue = std::make_shared<Mailbox>();
    SizeInt32 size{};
    int lastWidth = 0, lastHeight = 0;
    int64_t lastTimestamp = 0;

    WindowSession(HWND target, DWORD owner) : hwnd(target), pid(owner) {}

    void start() {
        check_bool(valid(hwnd, pid) && GraphicsCaptureSession::IsSupported());
        const auto factory = get_activation_factory<GraphicsCaptureItem, IGraphicsCaptureItemInterop>();
        check_hresult(factory->CreateForWindow(hwnd, guid_of<GraphicsCaptureItem>(), put_abi(item)));
        size = item.Size();
        if (size.Width < 160 || size.Height < 90 || size.Width > 9000 || size.Height > 5000)
            throw hresult_invalid_argument();
        check_hresult(D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr,
            D3D11_CREATE_DEVICE_BGRA_SUPPORT, nullptr, 0, D3D11_SDK_VERSION,
            device.put(), nullptr, context.put()));
        auto dxgi = device.as<IDXGIDevice>();
        com_ptr<::IInspectable> inspectable;
        check_hresult(CreateDirect3D11DeviceFromDXGIDevice(dxgi.get(), inspectable.put()));
        pool = Direct3D11CaptureFramePool::CreateFreeThreaded(inspectable.as<IDirect3DDevice>(),
            DirectXPixelFormat::B8G8R8A8UIntNormalized, 3, size);
        session = pool.CreateCaptureSession(item);
        if (auto cursor = session.try_as<IGraphicsCaptureSession2>()) cursor.IsCursorCaptureEnabled(false);
        // Do not opt into secondary windows, borderless-mode permission or any
        // change to the capture policy of the game / our own overlay windows.
        token = pool.FrameArrived([mailbox = queue](auto const& sender, auto const&) noexcept {
            try { mailbox->offer(sender); } catch (...) {} // closing / device lost
        });
        session.StartCapture();
    }

    ~WindowSession() {
        try { if (pool && token.value) pool.FrameArrived(token); } catch (...) {}
        try { if (session) session.Close(); } catch (...) {}
        try { if (pool) pool.Close(); } catch (...) {}
    }

    // 1 = fresh, 0 = no new image, -1 = unavailable, -2 = geometry changed.
    int read(int x, int y, int w, int h, uint8_t* pixels, int capacity) {
        if (!valid(hwnd, pid) || !pixels || w <= 0 || w > 8192 || h <= 0 || h > 4320 || capacity < w*h*4)
            return -1;
        auto frame = queue->take();
        if (!frame) return 0;
        const auto actual = frame.ContentSize();
        if (actual.Width != size.Width || actual.Height != size.Height) return -2;
        const auto stamp = frame.SystemRelativeTime().count();
        LARGE_INTEGER now{}, freq{};
        QueryPerformanceCounter(&now);
        QueryPerformanceFrequency(&freq);
        const auto age = static_cast<int64_t>(now.QuadPart * (10000000.0 / freq.QuadPart)) - stamp;
        if (stamp <= lastTimestamp || age > 7500000 || age < -1000000) return 0;
        lastTimestamp = stamp;

        RECT outer{};
        auto matches = [&](RECT r) {
            return r.right-r.left == size.Width && r.bottom-r.top == size.Height;
        };
        // Frame origin is the visible DWM border, not the shadow or the desktop.
        if (FAILED(DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, &outer, sizeof(outer))) || !matches(outer)) {
            if (!GetWindowRect(hwnd, &outer) || !matches(outer)) return -2;
        }
        x -= outer.left;
        y -= outer.top;
        if (x < 0 || y < 0 || x+w > size.Width || y+h > size.Height) return -2;
        auto access = frame.Surface().as<::Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess>();
        com_ptr<ID3D11Texture2D> source;
        check_hresult(access->GetInterface(__uuidof(ID3D11Texture2D), source.put_void()));
        D3D11_TEXTURE2D_DESC desc{};
        source->GetDesc(&desc);
        if (desc.Width < UINT(x+w) || desc.Height < UINT(y+h) || desc.Format != DXGI_FORMAT_B8G8R8A8_UNORM) return -2;
        if (!staging || w != lastWidth || h != lastHeight) {
            D3D11_TEXTURE2D_DESC dst{};
            dst.Width = w;
            dst.Height = h;
            dst.Format = desc.Format;
            dst.ArraySize = dst.MipLevels = dst.SampleDesc.Count = 1;
            dst.Usage = D3D11_USAGE_STAGING;
            dst.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
            staging = nullptr;
            check_hresult(device->CreateTexture2D(&dst, nullptr, staging.put()));
            lastWidth = w;
            lastHeight = h;
        }
        const D3D11_BOX box{ UINT(x), UINT(y), 0, UINT(x+w), UINT(y+h), 1 };
        context->CopySubresourceRegion(staging.get(), 0, 0, 0, 0, source.get(), 0, &box);
        D3D11_MAPPED_SUBRESOURCE mapped{};
        check_hresult(context->Map(staging.get(), 0, D3D11_MAP_READ, 0, &mapped));
        for (int row = 0; row < h; ++row) {
            std::memcpy(pixels + row*w*4, static_cast<uint8_t*>(mapped.pData) + size_t(row)*mapped.RowPitch, w*4);
        }
        context->Unmap(staging.get(), 0);
        return 1;
    }
};
}

extern "C" __declspec(dllexport) void* __stdcall OpenWindowFrames(HWND hwnd, DWORD owner) noexcept {
    try {
        auto value = std::make_unique<WindowSession>(hwnd, owner);
        value->start();
        return value.release();
    } catch (...) { return nullptr; }
}

extern "C" __declspec(dllexport) int __stdcall ReadWindowFrame(void* handle, int x, int y, int width, int height,
    uint8_t* pixels, int capacity) noexcept {
    try {
        return handle ? static_cast<WindowSession*>(handle)->read(x, y, width, height, pixels, capacity) : -1;
    } catch (...) { return -1; }
}

extern "C" __declspec(dllexport) void __stdcall CloseWindowFrames(void* handle) noexcept {
    delete static_cast<WindowSession*>(handle);
}
