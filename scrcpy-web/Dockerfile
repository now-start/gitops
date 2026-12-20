FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    adb ca-certificates curl ffmpeg libsdl2-2.0-0 libusb-1.0-0 libgl1-mesa-dri \
    xvfb x11vnc novnc websockify nginx procps \
    && rm -rf /var/lib/apt/lists/*
ADD --checksum=sha256:7daf05af5d575862e62b068cf6852d6068faf7ef3178f3735e3953e778fbf0ab https://github.com/Genymobile/scrcpy/releases/download/v4.0/scrcpy-linux-x86_64-v4.0.tar.gz /tmp/scrcpy.tar.gz
RUN mkdir /opt/scrcpy && tar xzf /tmp/scrcpy.tar.gz -C /opt/scrcpy --strip-components=1 \
    && rm /tmp/scrcpy.tar.gz && ldd /opt/scrcpy/scrcpy
ENV DISPLAY=:0 SDL_RENDER_DRIVER=software SCRCPY_SERVER_PATH=/opt/scrcpy/scrcpy-server
COPY nginx.conf /etc/nginx/nginx.conf
COPY start.sh /start.sh
CMD ["bash", "/start.sh"]
