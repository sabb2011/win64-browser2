/* Подготовка диска Windows внутри браузера: форматирует NTFS и раскладывает образ из install.wim. */
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <emscripten.h>
#include <wimlib.h>
int mkntfs_main(int argc, char **argv);
static int last = -1;
static enum wimlib_progress_status prog(enum wimlib_progress_msg m, union wimlib_progress_info *i, void *c)
{
    if (m == WIMLIB_PROGRESS_MSG_EXTRACT_STREAMS && i->extract.total_bytes) {
        int p = i->extract.completed_bytes * 1000 / i->extract.total_bytes;
        if (p != last) { last = p; EM_ASM({ Module.onprog($0) }, p); }
    }
    return WIMLIB_PROGRESS_STATUS_CONTINUE;
}
static int fail(const char *w, int r) { EM_ASM({ Module.fail = UTF8ToString($0) + ': ' + UTF8ToString($1) }, w, wimlib_get_error_string(r)); return r; }
/* Достаёт из образа загрузчик и файлы, подпись которых проверяется при загрузке. */
EMSCRIPTEN_KEEPALIVE int prep_boot_files(int idx)
{
    static const char *const f[] = { "/Windows/Boot/PCAT/bootmgr", "/Windows/System32/winload.exe", "/Windows/System32/ntoskrnl.exe" };
    WIMStruct *w; int r = wimlib_open_wim("/install.wim", 0, &w), bad = 0;
    if (r) return fail("install.wim", r);
    for (int i = 0; i < 3; i++)
        if (wimlib_extract_paths(w, idx, "/x", f + i, 1, WIMLIB_EXTRACT_FLAG_NO_ACLS | WIMLIB_EXTRACT_FLAG_NO_ATTRIBUTES | WIMLIB_EXTRACT_FLAG_NO_PRESERVE_DIR_STRUCTURE)) bad++;
    wimlib_free(w);
    return bad;
}
EMSCRIPTEN_KEEPALIVE int prep_info(void)
{
    wimlib_global_init(WIMLIB_INIT_FLAG_DEFAULT_CASE_INSENSITIVE);
    WIMStruct *w; struct wimlib_wim_info in; int r = wimlib_open_wim("/install.wim", 0, &w);
    if (r) return fail("install.wim", r);
    wimlib_get_wim_info(w, &in);
    for (unsigned k = 1; k <= in.image_count; k++) {
        const char *q[] = { "NAME", "WINDOWS/EDITIONID", "WINDOWS/ARCH", "WINDOWS/LANGUAGES/DEFAULT", "TOTALBYTES", "DISPLAYNAME", "WINDOWS/VERSION/MAJOR", "WINDOWS/VERSION/MINOR" };
        const char *v[8];
        for (int j = 0; j < 8; j++) { v[j] = wimlib_get_image_property(w, k, q[j]); if (!v[j]) v[j] = ""; }
        EM_ASM({ Module.images.push([$0].concat([$1, $2, $3, $4, $5, $6, $7, $8].map(x => UTF8ToString(x)))) }, k, v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7]);
    }
    wimlib_free(w);
    return 0;
}
EMSCRIPTEN_KEEPALIVE int prep_apply(int idx)
{
    char *a[] = { "mkntfs", "-F", "-Q", "-q", "-s", "512", "-p", "2048", "-H", "255", "-S", "63", "-L", "Windows", "/vol", NULL };
    if (mkntfs_main(15, a)) { EM_ASM({ Module.fail = 'не удалось создать раздел NTFS' }); return 1; }
    WIMStruct *w; int r = wimlib_open_wim_with_progress("/install.wim", 0, &w, prog, NULL);
    if (r) return fail("install.wim", r);
    if ((r = wimlib_add_tree(w, idx, "/add", "/", WIMLIB_ADD_FLAG_NO_ACLS))) return fail("файлы настройки", r);
    if ((r = wimlib_extract_image(w, idx, "/vol", WIMLIB_EXTRACT_FLAG_NTFS))) return fail("распаковка", r);
    wimlib_free(w);
    return 0;
}
struct timeval; /* emscripten has neither; the NTFS path of wimlib does not use them */
int futimes(int fd, const struct timeval *tv) { return 0; }
int lutimes(const char *p, const struct timeval *tv) { return 0; }
