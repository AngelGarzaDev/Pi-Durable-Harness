#pragma once

static void test_spaced_2x()
{
	using namespace spaced_2x;
	assert(!g_spaced.load());
	for (int value : {-1,1,0,1,2,1,-1})
	{
		saved_timing = value;
		load_fg_timing();
		assert(g_spaced.load() == (value == 1));
	}
	struct Options { sl::BaseStructure base; uint32_t mode, count; } options{{},1,1};
	g_dlssg_set_options = [](const sl::ViewportHandle &, const sl::BaseStructure &) -> uint32_t { return 0; };
	g_fg_test = 3;
	g_fg_mult = 2;
	for (unsigned most : {0u, 1u, 3u, 5u})
	for (auto format : {DXGI_FORMAT_R8G8B8A8_UNORM, DXGI_FORMAT_R10G10B10A2_UNORM})
	{
		g_fg_most = most;
		g_hud_format = format;
		g_ui_native = format == DXGI_FORMAT_R10G10B10A2_UNORM;
		assert(on_dlssg_set_options({},options.base) == 0 && g_fg_requested.load() == 1);
		for (int mode : {0, 1})
		{
			saved_timing = mode;
			load_fg_timing();
			for (unsigned n = 0; n < 80; ++n)
			{
				const auto p = observe_spaced(n/2,1000+n*9250);
				assert(p.active == (mode == 1));
				if (mode && n >= 4) assert(p.step == int(n%2));
			}
			// No timing pattern should override a saved choice.
			for (unsigned n = 0; n < 80; ++n)
				assert(observe_spaced(40+n/2,741000+n/2*12600+(n%2)*500).active == (mode == 1));
		}
	}
	++g_swapchain_generation;
	assert(observe_spaced(80,1245000).step == unknown);
	g_on = false;
	assert(!observe_spaced(80,1250000).active);
	g_on = true;
	assert(observe_spaced(81,1260000).active);
	g_fg_mult = 4;
	assert(!on_dlssg_set_options({}, options.base) && options.count == 1 && g_fg_requested == 3);
	for (unsigned n = 0; n < 48; ++n)
	{
		auto p = observe_spaced(82+n/4,1270000+n*5000);
		assert(p.active && p.step == unknown);
	}
	g_fg_mult = 0;
	assert(!on_dlssg_set_options({},options.base) && g_fg_requested == 1);
	options.mode = 0;
	assert(!on_dlssg_set_options({},options.base) && !observe_spaced(95,1520000).active);
	g_dlssg_set_options = nullptr;
	g_fg_test = 0;
	g_fg_most = 0;
	g_hud_format = DXGI_FORMAT_UNKNOWN;
	g_ui_native = false;
	saved_timing = -1;
	load_fg_timing();

	// Both directions of a transient marker shift, including across token wrap.
	for (int separation = 1; separation <= 6; ++separation)
	for (int shift : {-1,1})
	{
		Tracker t;
		unsigned n = 0;
		for (int i = 0; i < 30; ++i)
		{
			const int count = 2 + (i == 12 ? shift : i == 12+separation ? -shift : 0);
			for (int j = 0; j < count; ++j, ++n)
			{
				const Picture p = t.observe(0xfffffff0u + i, 1+n*9250+(n%3)*230);
				if (n >= 16) assert(p.active && p.step != unknown && 2*i+p.step == int(n));
			}
		}
		assert(t.observe(14,900000).step == unknown);
	}

	// A missing next camera must fall back without borrowing another view.
	const Axes a{{1,0,0},{0,0,1},{0,1,0}};
	Frame prev, cur, next;
	prev.index = 9; prev.has_camera = true; prev.axes = a;
	cur.index = 10; cur.has_camera = true; cur.axes = turned(a,.1,0);
	next.index = 11; next.axes = turned(a,.2,0);
	Axes drawn = cur.axes;
	views::Pose orbit;
	const Picture p{true,10,2,0};
	assert(spaced_camera(p,prev,cur,next,1.0,drawn,orbit) == 0);
	assert(between(drawn.fwd,turned(a,.05,0).fwd) < 1e-6);
	next.has_camera = true;
	assert(spaced_camera(p,prev,cur,next,1.0,drawn,orbit) == 2);
	assert(between(drawn.fwd,turned(a,.15,0).fwd) < 1e-6);
	next.profile.mode = views::Drive;
	assert(spaced_camera(p,prev,cur,next,1.0,drawn,orbit) == 0);
	puts("PASS manual Original and Spaced settings, SDR/HDR, 2x/4x, camera continuity, fallbacks and resets");
}

static void test_turn_latency()
{
	// Three pictures, each consuming one report. A later warp can use
	// older input. Its timestamp already includes the applied delay.
	pc_latency::Tracker t;
	for (bool flip : {false,true})
	for (uint64_t delay : {0ull,12000ull})
	{
		t.reset(0, 100);
		t.present(true, 1, 0, 0, 1000);
		for (unsigned n = 1; n <= 3; ++n)
		{
			const uint64_t now = n * 20000 + delay + 5000;
			t.present(true, n+1, n, n, now);
			t.observe(n, flip ? now-1000 : 0, now,
				[](uint64_t n) { return n; },
				[delay](uint64_t n) { return n*20000 + delay + 2000; },
				[](uint64_t n) { return n*20000; });
		}
		const auto r = t.sample(100000);
		assert(r.us == (flip ? 4000 : 2000)+delay && r.flip == flip);
		assert(!t.sample(600000).us);
	}
	puts("PASS turn latency includes applied delay once for GPU and refresh estimates");
}
