// Exercise the add-on's capture, bare-frame copy and final composite on D3D12 WARP.
// Check RGB10A2 output with both packed and FP16 scene/HUD inputs.
#include <DirectXPackedVector.h>
static void test_hud()
{
	ComPtr<ID3D12Debug> debug;
	if (SUCCEEDED(D3D12GetDebugInterface(IID_PPV_ARGS(&debug)))) debug->EnableDebugLayer();
	ComPtr<IDXGIFactory4> factory;
	ComPtr<IDXGIAdapter> adapter;
	assert(SUCCEEDED(CreateDXGIFactory1(IID_PPV_ARGS(&factory))));
	assert(SUCCEEDED(factory->EnumWarpAdapter(IID_PPV_ARGS(&adapter))));
	assert(SUCCEEDED(D3D12CreateDevice(adapter.Get(), D3D_FEATURE_LEVEL_11_0, IID_PPV_ARGS(&g_list_device))));
	g_device = g_list_device.Get();
	ComPtr<ID3D12CommandQueue> queue;
	D3D12_COMMAND_QUEUE_DESC q = {};
	assert(SUCCEEDED(g_device->CreateCommandQueue(&q, IID_PPV_ARGS(&queue))));
	ComPtr<ID3D12Fence> fence;
	assert(SUCCEEDED(g_device->CreateFence(0, D3D12_FENCE_FLAG_NONE, IID_PPV_ARGS(&fence))));
	assert(pass_objects());
	D3D12_DESCRIPTOR_HEAP_DESC heap = {D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV, 4, D3D12_DESCRIPTOR_HEAP_FLAG_SHADER_VISIBLE};
	ComPtr<ID3D12DescriptorHeap> views;
	assert(SUCCEEDED(g_device->CreateDescriptorHeap(&heap, IID_PPV_ARGS(&views))));
	g_back_width = g_back_height = 8;
	assert(hud_format(DXGI_FORMAT_R16G16B16A16_FLOAT) == DXGI_FORMAT_UNKNOWN);
	auto buffer = [](bool upload) {
		D3D12_HEAP_PROPERTIES props = {};
		props.Type = upload ? D3D12_HEAP_TYPE_UPLOAD : D3D12_HEAP_TYPE_READBACK;
		D3D12_RESOURCE_DESC desc = {};
		desc.Dimension = D3D12_RESOURCE_DIMENSION_BUFFER;
		desc.Width = 8192;
		desc.Height = desc.DepthOrArraySize = desc.MipLevels = desc.SampleDesc.Count = 1;
		desc.Layout = D3D12_TEXTURE_LAYOUT_ROW_MAJOR;
		ComPtr<ID3D12Resource> result;
		assert(SUCCEEDED(g_device->CreateCommittedResource(&props, D3D12_HEAP_FLAG_NONE, &desc,
			upload ? D3D12_RESOURCE_STATE_GENERIC_READ : D3D12_RESOURCE_STATE_COPY_DEST, nullptr, IID_PPV_ARGS(&result))));
		return result;
	};
	auto upload = buffer(true), readback = buffer(false);
	UINT64 tick = 0;
	for (const auto format : {DXGI_FORMAT_R8G8B8A8_TYPELESS, DXGI_FORMAT_R10G10B10A2_TYPELESS,
		DXGI_FORMAT_R10G10B10A2_UNORM, DXGI_FORMAT_R16G16B16A16_FLOAT,
		DXGI_FORMAT_R16G16B16A16_TYPELESS, DXGI_FORMAT_R8G8B8A8_TYPELESS})
	{
		const auto typed = readable(format);
		const bool fp16 = typed == DXGI_FORMAT_R16G16B16A16_FLOAT;
		const bool hdr = fp16 || typed == DXGI_FORMAT_R10G10B10A2_UNORM;
		const auto output = hdr ? DXGI_FORMAT_R10G10B10A2_UNORM : DXGI_FORMAT_R8G8B8A8_UNORM;
		g_hud_format = hud_format(output);
		ComPtr<ID3D12CommandAllocator> alloc;
		ComPtr<ID3D12GraphicsCommandList> list;
		assert(SUCCEEDED(g_device->CreateCommandAllocator(D3D12_COMMAND_LIST_TYPE_DIRECT, IID_PPV_ARGS(&alloc))));
		assert(SUCCEEDED(g_device->CreateCommandList(0, D3D12_COMMAND_LIST_TYPE_DIRECT, alloc.Get(), nullptr, IID_PPV_ARGS(&list))));
		const auto flags = D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS;
		auto scene = texture(format, 8, 8, flags), shown = texture(format, 8, 8, flags);
		auto other = texture(hdr ? DXGI_FORMAT_R8G8B8A8_TYPELESS : DXGI_FORMAT_R10G10B10A2_TYPELESS, 8, 8, flags);
		auto picture = texture(output, 8, 8, flags), out = texture(output, 8, 8, flags);
		assert(scene && shown && picture && out && other);
		auto move = [&](ID3D12Resource *r, D3D12_RESOURCE_STATES a, D3D12_RESOURCE_STATES b) {
			auto barrier = transition(r, a, b);
			list->ResourceBarrier(1, &barrier);
		};
		auto copy = [&](ID3D12Resource *r, int slot, bool input) {
			D3D12_TEXTURE_COPY_LOCATION tex = {}, buf = {};
			tex.pResource = r;
			buf.pResource = input ? upload.Get() : readback.Get();
			buf.Type = D3D12_TEXTURE_COPY_TYPE_PLACED_FOOTPRINT;
			const auto desc = r->GetDesc();
			buf.PlacedFootprint = {UINT64(slot)*2048, {readable(desc.Format), UINT(desc.Width), desc.Height, 1, 256}};
			if (input)
			{
				move(r, REST, D3D12_RESOURCE_STATE_COPY_DEST);
				list->CopyTextureRegion(&tex, 0, 0, 0, &buf, nullptr);
				move(r, D3D12_RESOURCE_STATE_COPY_DEST, REST);
			}
			else
			{
				move(r, REST, D3D12_RESOURCE_STATE_COPY_SOURCE);
				list->CopyTextureRegion(&buf, 0, 0, 0, &tex, nullptr);
			}
		};
		const auto pixel = [=](unsigned value, unsigned alpha) {
			return hdr ? value * 0x100401u + (alpha << 30) : value * 0x10101u + (alpha * 85u << 24);
		};
		UINT *p = nullptr;
		assert(SUCCEEDED(upload->Map(0, nullptr, reinterpret_cast<void **>(&p))));
		memset(p, 0, 8192);
		for (int x = 0; x < 8; x++)
		{
			if (fp16)
			{
				using DirectX::PackedVector::XMHALF4;
				reinterpret_cast<XMHALF4 *>(p)[x] = XMHALF4(.125f, .125f, .125f, 1.f);
				reinterpret_cast<XMHALF4 *>(p+512)[x] = XMHALF4(3.f, -1.f, 5.f, x == 3 ? .125f : 0.f);
				p[x+1024] = pixel(640, 3);
			}
			else
			{
				p[x] = pixel(30, 3);
				p[x+512] = pixel(60, hdr ? unsigned(x == 3) : x%4);
				p[x+1024] = pixel(150, 3);
			}
		}
		upload->Unmap(0, nullptr);
		copy(scene.Get(), 0, true);
		copy(shown.Get(), 1, true);
		copy(picture.Get(), 2, true);
		move(shown.Get(), REST, D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
		auto track = [](ID3D12Resource *r) {
			const reshade::api::resource handle = {reinterpret_cast<uint64_t>(r)};
			const auto usage = reshade::api::resource_usage::unordered_access;
			ui_barrier(nullptr, 1, &handle, nullptr, &usage);
		};
		ui_list_reset(nullptr);
		track(scene.Get()); track(other.Get()); track(shown.Get());
		t_ui.ran = 1;
		assert(!ui_layer_handed(list.Get(), scene.Get()));
		// Reject ambiguous output pairs and stale candidates after a mode switch.
		auto extra = texture(format, 8, 8, flags);
		track(shown.Get()); track(scene.Get()); track(extra.Get());
		t_ui.ran = 3;
		assert(!ui_layer_handed(list.Get(), scene.Get()));
		track(shown.Get()); track(scene.Get());
		t_ui.ran = 3;
		g_hud_format = readable(other->GetDesc().Format);
		assert(!ui_layer_handed(list.Get(), scene.Get()));
		g_hud_format = hud_format(output);
		auto finish_write = [](ID3D12Resource *r) {
			const reshade::api::resource handle = {reinterpret_cast<uint64_t>(r)};
			const auto before = reshade::api::resource_usage::unordered_access;
			const auto after = reshade::api::resource_usage::shader_resource;
			ui_barrier(nullptr, 1, &handle, &before, &after);
		};
		track(extra.Get()); finish_write(extra.Get());
		track(shown.Get()); track(scene.Get()); track(other.Get());
		t_ui.ran = 3;
		finish_write(scene.Get());
		assert(ui_layer_handed(list.Get(), scene.Get()) == shown.Get());
		assert(g_ui.copy->GetDesc().Format == typed);
		assert(copy_layer(g_hudless, scene.Get(), REST, list.Get()));
		if (hdr)
		{
			// HUD RGB is deliberately out of gamut. Only its alpha belongs in the PQ path.
			three_into_one(list.Get(), views.Get(), 0, g_pq_scene_signature.Get(), g_pq_scene_pipeline.Get(),
				picture.Get(), g_hudless.copy.Get(), g_ui.copy.Get(), out.Get(), 8, 8);
			copy(out.Get(), 0, false);
			copy(g_ui.copy.Get(), 1, false);
			move(g_ui.copy.Get(), D3D12_RESOURCE_STATE_COPY_SOURCE, REST);
		}
		else
		{
			ui_show_bare(list.Get(), shown.Get(), scene.Get(), REST);
			move(shown.Get(), D3D12_RESOURCE_STATE_UNORDERED_ACCESS, REST);
			three_into_one(list.Get(), views.Get(), 0, g_last_signature.Get(), g_last_pipeline.Get(), picture.Get(),
				g_ui.copy.Get(), g_hudless.copy.Get(), out.Get(), 8, 8);
			copy(shown.Get(), 0, false);
			copy(out.Get(), 1, false);
		}
		assert(SUCCEEDED(list->Close()));
		ID3D12CommandList *commands[] = {list.Get()};
		queue->ExecuteCommandLists(1, commands);
		assert(SUCCEEDED(queue->Signal(fence.Get(), ++tick)));
		assert(SUCCEEDED(fence->SetEventOnCompletion(tick, nullptr)));
		assert(SUCCEEDED(g_device->GetDeviceRemovedReason()));
		assert(SUCCEEDED(readback->Map(0, nullptr, reinterpret_cast<void **>(&p))));
		for (int x = 0; x < 8; x++)
		{
			if (hdr)
			{
				assert(p[x] == pixel(x == 3 ? (fp16 ? 128 : 30) : (fp16 ? 640 : 150), 3));
				if (fp16)
					assert((reinterpret_cast<const UINT64 *>(p+512)[x] >> 48) == (x == 3 ? 0x3000 : 0));
			}
			else
			{
				assert(p[x] == pixel(30, 3));
				assert(p[x+512] == pixel(60 + (3-x%4)*40, 3));
			}
		}
		readback->Unmap(0, nullptr);
		printf("PASS D3D12 HUD capture and %s from format %u to %u\n", hdr ? "HDR scene" : "SDR composite", format, output);
	}
}
