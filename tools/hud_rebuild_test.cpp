// A check of src\hud_rebuild.h outside the game: makes one of Cyberpunk 2077's two HUD shaders again from a copy of
// the game's own, and says what came of it.
//
//   hud_rebuild_test <folder with dxcompiler.dll, or - for the Windows SDK's> <the game's shader> [<a result to compare with>] [<where to write it>]
//
// The game's shaders are not in this repository. The add-on writes the compute shaders it sees at work to
// framewarp-shaders next to itself when asked to (framewarp-hudseq.on; see framewarp.cpp).
#include "../src/hud_rebuild.h"
#include <cstdio>

static std::vector<unsigned char> read(const char *path)
{
	std::vector<unsigned char> data;
	if (FILE *file = fopen(path, "rb"))
	{
		fseek(file, 0, SEEK_END);
		data.resize(ftell(file));
		fseek(file, 0, SEEK_SET);
		if (fread(data.data(), 1, data.size(), file) != data.size())
			data.clear();
		fclose(file);
	}
	return data;
}

int main(int argc, char **argv)
{
	if (argc < 3)
	{
		printf("hud_rebuild_test <folder with dxcompiler.dll, or -> <the game's shader> [<a result to compare with>] [<where to write it>]\n");
		return 2;
	}
	std::wstring folder;
	for (const char *p = argv[1]; *p != 0; ++p)
		folder += static_cast<wchar_t>(static_cast<unsigned char>(*p));
	if (folder == L"-")
		folder = L"?:\\none\\";
	else if (folder.back() != L'\\')
		folder += L'\\';
	HudRebuild::Tools tools;
	if (!HudRebuild::load(folder, tools))
	{
		printf("no dxcompiler.dll\n");
		return 1;
	}
	printf("compiler from %ls\n", tools.from.c_str());
	const std::vector<unsigned char> code = read(argv[2]);
	const int which = HudRebuild::known(code.data(), code.size());
	if (which < 0)
	{
		printf("%s is not one of the two shaders (%zu bytes)\n", argv[2], code.size());
		return 1;
	}
	std::string why;
	const std::vector<unsigned char> made = HudRebuild::rebuild(tools, HudRebuild::KNOWN[which].kind, code.data(), code.size(), why);
	if (made.empty())
	{
		printf("not made: %s\n", why.c_str());
		return 1;
	}
	printf("made: shader %c, %zu bytes, signed\n", HudRebuild::KNOWN[which].kind, made.size());
	if (argc > 3 && argv[3][0] != '-')
	{
		const std::vector<unsigned char> expected = read(argv[3]);
		printf("%s\n", expected == made ? "the same as the one to compare with, byte for byte" : "NOT the same as the one to compare with");
	}
	if (argc > 4)
		if (FILE *file = fopen(argv[4], "wb"))
		{
			fwrite(made.data(), 1, made.size(), file);
			fclose(file);
		}
	return 0;
}
