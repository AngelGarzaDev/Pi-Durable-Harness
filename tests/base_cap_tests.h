#pragma once

namespace cap_tests
{
struct Token : sl::FrameToken
{
	uint32_t id = 0;
	operator uint32_t() const override { return id; }
};

static void run()
{
	using namespace base_cap;
	assert(!g_cap.target.load());
	assert(!rate(0) && !rate(-1) && !rate(NAN) && !rate(INFINITY) && !rate(501));
	assert(rate(10) == 1000 && rate(500) == 50000 && rate(59.94f) == 5994);
	constexpr int64_t hz = 10000000, start = 80000000;
	for (int fps : {1000, 2398, 5994, 8000, 9999, 14400, 24000, 50000})
	{
		Schedule s;
		for (uint32_t i = 0; i < 100000; ++i)
		{
			const int64_t exact = start + i * (hz * 100) / fps;
			assert(s.begin(i, true, fps, exact, hz) && s.due == exact);
			s.finish(exact + (i % 500), hz);
			assert(!s.begin(i, true, fps, exact, hz));
			assert(!s.begin(i, false, fps, exact, hz));
			assert(!s.begin(i + 1, false, fps, exact, hz));
		}
	}
	Schedule s;
	assert(s.begin(UINT32_MAX, false, 8000, start, hz));
	s.finish(start, hz);
	assert(!s.begin(UINT32_MAX, false, 8000, start, hz));
	assert(s.begin(0, false, 8000, start + 105000, hz) && s.due == start + 125000);
	s.finish(s.due, hz);
	const int64_t late = s.due + hz;
	assert(s.begin(1, true, 8000, late, hz) && late > s.due);
	s.finish(late, hz);
	assert(s.due == late + 125000);
	assert(!s.begin(2, false, 8000, late + 125000, hz));
	assert(s.begin(3, false, 8000, late + hz, hz)); // Reflex stopped calling.
	s.finish(late + hz, hz);
	assert(s.begin(4, true, 12000, late + hz + 3456, hz));
	assert(s.due == late + hz + 3456);
	// Call the actual Streamline lookup/wrapper, including failed lookups.
	static int calls = 0;
	static ReflexSleep *real = [](const sl::FrameToken &) -> uint32_t { ++calls; return 19; };
	g_get_feature_function = [](uint32_t feature, const char *, void *&fn) -> uint32_t {
		fn = reinterpret_cast<void *>(real);
		return feature == sl::FEATURE_REFLEX ? 0 : 31;
	};
	void *fn = nullptr;
	assert(on_get_feature_function(42, "slReflexSleep", fn) == 31 && fn == reinterpret_cast<void *>(real));
	assert(on_get_feature_function(sl::FEATURE_REFLEX, "slReflexSleep", fn) == 0);
	assert(fn == reinterpret_cast<void *>(&on_reflex_sleep));
	Token token;
	auto sleep = reinterpret_cast<ReflexSleep *>(fn);
	assert(sleep(token) == 19 && calls == 1 && g_cap.measured == 0);
	g_cap.target = 8000;
	assert(sleep(token) == 19 && calls == 2 && g_cap.measured == -1);
	g_cap.target = 0;
	assert(sleep(token) == 19 && calls == 3 && g_cap.measured == 0);
	g_reflex_sleep = nullptr;
	g_get_feature_function = nullptr;
	puts("PASS base cap: 800000 deadlines, fractional rates, duplicate tokens, wrap, stall, rate changes, fallback, Reflex passthrough");
}

// Opt in with tests\run.bat --bench. No game, GPU, or change to timer resolution.
static void bench()
{
	const int64_t hz = g_frequency.QuadPart;
	HANDLE work = CreateWaitableTimerExW(nullptr, nullptr, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, SYNCHRONIZE | TIMER_MODIFY_STATE);
	assert(work);
	for (int rate : {8000, 5994, 12000, 24000})
	{
		base_cap::Limiter cap;
		cap.target = rate;
		std::vector<double> ms;
		ms.reserve(400);
		int64_t last = 0;
		ULONG64 start_cycles = 0, end_cycles = 0;
		for (uint32_t frame = 0; frame <= 420; ++frame)
		{
			// Simulate work consuming 10-60% of each budget. Sleep(1) alone
			// can cost 15.6 ms on Windows, longer than the whole frame.
			if (frame)
			{
				LARGE_INTEGER duration;
				duration.QuadPart = -(100000000LL * (1 + frame % 6) / rate);
				assert(SetWaitableTimer(work, &duration, 0, nullptr, nullptr, FALSE));
				assert(WaitForSingleObject(work, 1000) == WAIT_OBJECT_0);
			}
			cap.pace(frame, true, hz);
			const int64_t released = base_cap::ticks();
			cap.pace(frame, false, hz);
			if (frame == 20)
				assert(QueryThreadCycleTime(GetCurrentThread(), &start_cycles));
			if (frame > 20)
				ms.push_back((released - last) * 1000.0 / hz);
			last = released;
		}
		assert(QueryThreadCycleTime(GetCurrentThread(), &end_cycles));
		std::sort(ms.begin(), ms.end());
		double sum = 0;
		for (double t : ms) sum += t;
		printf("target %.2f, n=400, actual %.3f FPS, ms: min %.4f p50 %.4f p95 %.4f p99 %.4f max %.4f, thread cycles/frame %.0f\n",
			rate / 100.0, 400000.0 / sum, ms.front(), ms[199], ms[379], ms[395], ms.back(), (end_cycles - start_cycles) / 400.0);
		fflush(stdout);
	}
	CloseHandle(work);
}
}
