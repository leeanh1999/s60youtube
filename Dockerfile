# Anh chay tren may chu Linux x86_64 (vd. i5-8500 co iGPU Intel), NAS Synology
# lan cac may ARM64 nhu Raspberry Pi / NAS Rockchip.

# ---- ffmpeg co ma hoa phan cung Rockchip MPP (chi ban ARM64) ----
# ffmpeg cua Alpine khong co h264_rkmpp. Ban "portable" cua jellyfin-ffmpeg co
# (build voi --enable-rkmpp --enable-rkrga, MPP/RGA lien ket tinh), nhung lai
# can glibc — gcompat cua Alpine thieu ham (fcntl64, __wmemcpy_chk). Nen lay
# kem 5 file glibc loi tu Debian (dung danh sach ldd do tren NAS) va chay qua
# trinh nap glibc rieng, khong dung toi thu vien cua Alpine.
# Ban x86 bo qua buoc nay: thu muc rong, lib/media.js thay khong co thi dung x264.
#
# mpp-soc-shim.so: thu vien MPP doc /proc/device-tree/compatible de biet chip;
# container thuong khong doc duoc nen MPP chi bat khoi H.264 cu, mat giai ma
# VP9/HEVC. Shim doi rieng duong dan do sang file ten chip (xem
# tools/mpp-soc-shim.c) — khoi phai noi long bao mat container.
FROM debian:bookworm-slim AS hwffmpeg
ARG TARGETARCH
ARG JELLYFIN_FFMPEG=8.1.3-2
COPY tools/mpp-soc-shim.c /tmp/mpp-soc-shim.c
RUN mkdir -p /opt/hwffmpeg \
 && if [ "$TARGETARCH" = "arm64" ]; then \
      apt-get update \
   && apt-get install -y --no-install-recommends curl ca-certificates xz-utils gcc libc6-dev \
   && mkdir -p /tmp/jf /opt/hwffmpeg/bin /opt/hwffmpeg/lib \
   && gcc -shared -fPIC -O2 -Wall -o /opt/hwffmpeg/lib/mpp-soc-shim.so /tmp/mpp-soc-shim.c \
   && curl -fsSL "https://github.com/jellyfin/jellyfin-ffmpeg/releases/download/v${JELLYFIN_FFMPEG}/jellyfin-ffmpeg_${JELLYFIN_FFMPEG}_portable_linuxarm64-gpl.tar.xz" \
      | tar -xJ -C /tmp/jf \
   && cp "$(find /tmp/jf -name ffmpeg -type f | head -1)" /opt/hwffmpeg/bin/ffmpeg \
   && for f in ld-linux-aarch64.so.1 libc.so.6 libm.so.6 libdl.so.2 libpthread.so.0; do \
        cp -L "/lib/aarch64-linux-gnu/$f" /opt/hwffmpeg/lib/; \
      done \
   && printf '#!/bin/sh\nexec /opt/hwffmpeg/lib/ld-linux-aarch64.so.1 --library-path /opt/hwffmpeg/lib --preload /opt/hwffmpeg/lib/mpp-soc-shim.so /opt/hwffmpeg/bin/ffmpeg "$@"\n' \
      > /opt/hwffmpeg/ffmpeg-hw \
   && chmod +x /opt/hwffmpeg/ffmpeg-hw /opt/hwffmpeg/bin/ffmpeg \
   && /opt/hwffmpeg/ffmpeg-hw -hide_banner -encoders | grep -q h264_rkmpp \
   && /opt/hwffmpeg/ffmpeg-hw -hide_banner -decoders | grep -q vp9_rkmpp \
   && rm -rf /tmp/jf /tmp/mpp-soc-shim.c /var/lib/apt/lists/*; \
    fi

# ---- app J2ME (S60Tube.jar) ----
# May chu tu phat file cai app qua /app (xem server.js), khoi can may chu file
# rieng. Chay tren nen cua may build ($BUILDPLATFORM): jar khong phu thuoc
# kien truc, khoi phai gia lap ARM. MIDlet-Version chi nhan so a.b.c; may
# Nokia chi chiu cap nhat len so lon hon — CI truyen so lan chay vao day.
FROM --platform=$BUILDPLATFORM maven:3.9-eclipse-temurin-17 AS j2me
ARG J2ME_VERSION=1.0.0
WORKDIR /src
# Tai cong cu (ECJ, ProGuard, API cua may) thanh lop rieng: chi doi ma nguon
# app thi khong tai lai.
COPY j2me/tools/pom.xml j2me/tools/pom.xml
RUN mvn -q -f j2me/tools/pom.xml dependency:copy-dependencies -DoutputDirectory=../build/lib
COPY j2me/ j2me/
RUN VERSION="$J2ME_VERSION" bash j2me/build.sh

FROM node:22-alpine

# ffmpeg de chuyen ma, python3 + yt-dlp de lay luong, tini de nhan tin hieu dung.
# Dung ffmpeg cua he dieu hanh thay vi goi ffmpeg-static, vi goi do chi co ban x86.
# yt-dlp-ejs la bo giai cau do JavaScript cua YouTube: thieu no thi may da dang
# nhap khong lay duoc luong nao (Node lam noi chay san trong anh nay).
RUN apk add --no-cache \
      ffmpeg \
      python3 \
      py3-pip \
      tini \
      ca-certificates \
 && pip install --no-cache-dir --break-system-packages --upgrade yt-dlp yt-dlp-ejs

# Ban amd64: driver VAAPI cho iGPU Intel (Quick Sync) de ffmpeg cua Alpine dung
# h264_vaapi va giai ma H.264/VP9 tren GPU. iHD (intel-media-driver) cho
# Broadwell tro ve sau (vd. i5-8500 / UHD 630), i965 cho chip cu hon. vainfo
# (libva-utils) de kiem tra: docker exec s60youtube vainfo
# May khong cap /dev/dri cho container thi lib/media.js tu dung x264.
RUN if [ "$(apk --print-arch)" = "x86_64" ]; then \
      apk add --no-cache intel-media-driver libva-intel-driver libva-utils; \
    fi

# CI truyen vao de trang Gioi thieu bao duoc dang chay ban nao —
# co the doi chieu sau khi cap nhat tren NAS.
ARG BUILD_VERSION=dev
ARG BUILD_DATE=

ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    FFMPEG_PATH=/usr/bin/ffmpeg \
    HW_FFMPEG_PATH=/opt/hwffmpeg/ffmpeg-hw \
    BUILD_VERSION=${BUILD_VERSION} \
    BUILD_DATE=${BUILD_DATE}

COPY --from=hwffmpeg /opt/hwffmpeg /opt/hwffmpeg

WORKDIR /app

# Chep manifest truoc de Docker dung lai lop cai dat khi chi doi ma nguon.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --omit=optional && npm cache clean --force

COPY . .

COPY --from=j2me /src/j2me/build/S60Tube.jar /src/j2me/build/S60Tube.jad /app/dist/

RUN mkdir -p /data/cache
VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO /dev/null http://127.0.0.1:${PORT}/ || exit 1

ENTRYPOINT ["/sbin/tini", "--", "sh", "/app/docker-entrypoint.sh"]
