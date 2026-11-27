/*
 * Cho thu vien Rockchip MPP (lien ket tinh trong jellyfin-ffmpeg) biet ten chip
 * ma khong phai noi long bao mat container.
 *
 * MPP doc /proc/device-tree/compatible de biet chip la gi (osal/mpp_soc.c).
 * Doc khong duoc thi no dung cau hinh "chip la": chi bat khoi H.264 cu
 * (vdpu2/vepu2), bo qua khoi giai ma H.264/HEVC/VP9 (rkvdec, vdpu34x) va ma hoa
 * vepu540. Trong container thuong, Docker che /sys/firmware (noi
 * /proc/device-tree tro toi) va AppArmor chan doc; bo che ca hai thi duoc,
 * nhung s60tube mo ra Internet nen khong muon vay.
 *
 * Thu vien nay nap truoc ffmpeg (ld.so --preload, xem Dockerfile) va chi doi
 * dung mot duong dan: mo /proc/device-tree/compatible thi mo file trong bien
 * MPP_DT_COMPATIBLE_FILE thay vao (lib/media.js ghi file do tu bien HW_SOC).
 * Khong co bien thi khong lam gi ca.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdlib.h>
#include <string.h>

static const char *swap_path(const char *path)
{
    if (path && strcmp(path, "/proc/device-tree/compatible") == 0) {
        const char *alt = getenv("MPP_DT_COMPATIBLE_FILE");
        if (alt && *alt)
            return alt;
    }
    return path;
}

static int wants_mode(int flags)
{
    return (flags & O_CREAT) || ((flags & O_TMPFILE) == O_TMPFILE);
}

#define WRAP_OPEN(name)                                                     \
    int name(const char *path, int flags, ...)                              \
    {                                                                       \
        static int (*real)(const char *, int, ...);                         \
        int mode = 0;                                                       \
        if (!real)                                                          \
            real = (int (*)(const char *, int, ...))dlsym(RTLD_NEXT, #name); \
        if (wants_mode(flags)) {                                            \
            va_list ap;                                                     \
            va_start(ap, flags);                                            \
            mode = va_arg(ap, int);                                         \
            va_end(ap);                                                     \
        }                                                                   \
        return real(swap_path(path), flags, mode);                          \
    }

#define WRAP_OPENAT(name)                                                        \
    int name(int dirfd, const char *path, int flags, ...)                        \
    {                                                                            \
        static int (*real)(int, const char *, int, ...);                         \
        int mode = 0;                                                            \
        if (!real)                                                               \
            real = (int (*)(int, const char *, int, ...))dlsym(RTLD_NEXT, #name); \
        if (wants_mode(flags)) {                                                 \
            va_list ap;                                                          \
            va_start(ap, flags);                                                 \
            mode = va_arg(ap, int);                                              \
            va_end(ap);                                                          \
        }                                                                        \
        return real(dirfd, swap_path(path), flags, mode);                        \
    }

#define WRAP_OPEN_2(name)                                                  \
    int name(const char *path, int flags)                                  \
    {                                                                      \
        static int (*real)(const char *, int);                             \
        if (!real)                                                         \
            real = (int (*)(const char *, int))dlsym(RTLD_NEXT, #name);    \
        return real(swap_path(path), flags);                               \
    }

WRAP_OPEN(open)
WRAP_OPEN(open64)
WRAP_OPENAT(openat)
WRAP_OPENAT(openat64)
WRAP_OPEN_2(__open_2)
WRAP_OPEN_2(__open64_2)
