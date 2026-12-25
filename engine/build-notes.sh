#!/bin/bash
# Команды, которыми собран движок (Ubuntu 24.04). Исходники: github.com/ktock/qemu-wasm, коммит 0ef7b4e, + qemu-wasm.patch; Emscripten 3.1.50.
source /opt/b/emsdk/emsdk_env.sh 2>/dev/null
export PATH=/opt/b/venv/bin:$PATH
export TARGET=/opt/b/target
export CFLAGS="-O2 -matomics -mbulk-memory -DNDEBUG -sWASM_BIGINT -DWASM_BIGINT -pthread -sMALLOC=mimalloc -sASYNCIFY=1" 
export CXXFLAGS="$CFLAGS" LDFLAGS="-L$TARGET/lib -O2" CPATH="$TARGET/include"
export PKG_CONFIG_PATH=$TARGET/lib/pkgconfig PKG_CONFIG_LIBDIR=$TARGET/lib/pkgconfig EM_PKG_CONFIG_PATH=$TARGET/lib/pkgconfig
export CHOST=wasm32-unknown-linux MAKEFLAGS=-j4
( cd /opt/b/zlib && emconfigure ./configure --prefix=$TARGET --static && make install ) >z.log 2>&1 && echo zlib ok || echo zlib FAIL
echo 'int h(void);' >/dev/null
cat > /opt/b/res.c <<'C'
#include <netdb.h>
int res_query(const char *name, int class, int type, unsigned char *dest, int len){ h_errno = HOST_NOT_FOUND; return -1; }
C
emcc $CFLAGS -c /opt/b/res.c -fPIC -o /opt/b/res.o && emar rcs $TARGET/lib/libresolv.a /opt/b/res.o
( cd /opt/b/libffi && autoreconf -fiv && LDFLAGS="$LDFLAGS -sEXPORTED_RUNTIME_METHODS='getTempRet0,setTempRet0'" emconfigure ./configure --host=$CHOST --prefix=$TARGET --enable-static --disable-shared --disable-dependency-tracking --disable-builddir --disable-multi-os-directory --disable-raw-api --disable-structs --disable-docs && emmake make install SUBDIRS=include ) >ffi.log 2>&1 && echo ffi ok || echo ffi FAIL &
( cd /opt/b/pixman && emconfigure ./configure --host=$CHOST --prefix=$TARGET --enable-static --disable-shared && emmake make -C pixman install && emmake make install-pkgconfigDATA ) >pix.log 2>&1 && echo pix ok || echo pix FAIL &
( cd /opt/b/pcre2 && ([ -f configure ] || autoreconf -fi) && emconfigure ./configure --host=$CHOST --prefix=$TARGET --enable-static --disable-shared --disable-pcre2grep-libz && emmake make install-libLTLIBRARIES install-nodist_includeHEADERS install-pkgconfigDATA ) >pcre.log 2>&1 && echo pcre ok || echo pcre FAIL &
wait
export CFLAGS="-Wno-error=incompatible-function-pointer-types -Wincompatible-function-pointer-types -O2 -matomics -mbulk-memory -DNDEBUG -pthread -sWASM_BIGINT -sMALLOC=mimalloc -sASYNCIFY=1"; export CXXFLAGS="$CFLAGS"
cat > /opt/b/wrap.sh <<'W'
#!/bin/bash
cmd="$1"; shift; a=(); for x in "$@"; do a+=("${x//-Werror=unused-command-line-argument/-Wno-error=unused-command-line-argument}"); done; exec "$cmd" "${a[@]}"
W
cat > /opt/b/cross.meson <<'W'
[host_machine]
system = 'emscripten'
cpu_family = 'wasm32'
cpu = 'wasm32'
endian = 'little'
[binaries]
c = ['bash', '/opt/b/wrap.sh', 'emcc']
cpp = ['bash', '/opt/b/wrap.sh', 'em++']
ar = 'emar'
ranlib = 'emranlib'
pkgconfig = ['pkg-config', '--static']
W
cd /opt/b/glib; rm -rf _build
meson setup _build --prefix=$TARGET --cross-file=/opt/b/cross.meson --default-library=static --buildtype=release --force-fallback-for=gvdb -Dselinux=disabled -Dxattr=false -Dlibmount=disabled -Dnls=disabled -Dtests=false -Dglib_assert=false -Dglib_checks=false >/opt/b/glib.log 2>&1 || { tail -15 /opt/b/glib.log; exit 1; }
sed -i -E "/#define HAVE_(CLOSE_RANGE|EPOLL_CREATE|KQUEUE|POSIX_SPAWN|FALLOCATE) 1/d" _build/config.h
meson install -C _build >>/opt/b/glib.log 2>&1 && echo glib ok || { echo FAIL; grep -n "error" /opt/b/glib.log | head; tail -15 /opt/b/glib.log; }
unset CFLAGS CXXFLAGS LDFLAGS CPATH
export CPATH=$TARGET/include
export CFLAGS="-O2 -matomics -mbulk-memory" LDFLAGS="-L$TARGET/lib"
X="-O3 -Wno-error=unused-command-line-argument -matomics -mbulk-memory -DNDEBUG -DG_DISABLE_ASSERT -D_GNU_SOURCE -sASYNCIFY=1 -pthread -sPROXY_TO_PTHREAD=1 -sFORCE_FILESYSTEM -sALLOW_TABLE_GROWTH -sTOTAL_MEMORY=2300MB -sWASM_BIGINT -sMALLOC=mimalloc -sEXPORT_ES6=1 -sASYNCIFY_IMPORTS=ffi_call_js"
mkdir -p /opt/b/out && cd /opt/b/out
emconfigure /opt/b/qemu/configure --static --target-list=x86_64-softmmu --cpu=wasm32 --cross-prefix= --without-default-features --enable-system --with-coroutine=fiber --disable-werror --extra-cflags="$X" --extra-cxxflags="$X" --extra-ldflags="-sEXPORTED_RUNTIME_METHODS=getTempRet0,setTempRet0,addFunction,removeFunction,FS -sEXIT_RUNTIME=0" >/opt/b/conf.log 2>&1
# Итоговая линковка: команда ninja с заменами
ninja -t commands qemu-system-x86_64 | tail -1 | sed 's/2300MB/1792MB/g; s/MALLOC=mimalloc/MALLOC=dlmalloc/g; s/$/ -sABORTING_MALLOC=0 -sSTACK_SIZE=4MB -sDEFAULT_PTHREAD_STACK_SIZE=4MB -sASYNCIFY_STACK_SIZE=65536/' | bash
# Подготовка диска: wimlib 1.14.4 + ntfs-3g 2022.10.3
export CFLAGS="-O3" PKG_CONFIG_LIBDIR=$T/lib/pkgconfig
cd /opt/b/src-ntfs-3g && ([ -f configure ] || ./autogen.sh) && emconfigure ./configure --host=wasm32-unknown-linux --prefix=$T --exec-prefix=$T --disable-shared --enable-static --disable-ntfs-3g --enable-ntfsprogs --disable-crypto --without-uuid --without-hd --disable-ldconfig --with-fuse=none && emmake make -C libntfs-3g install && emmake make -C include install && (emmake make -C ntfsprogs) && cp libntfs-3g/libntfs-3g.pc $T/lib/pkgconfig/ 
cd /opt/b/src-wimlib && ([ -f configure ] || autoreconf -fi) && emconfigure ./configure --host=wasm32-unknown-linux --prefix=$T --disable-shared --enable-static --without-fuse --with-ntfs-3g && emmake make libwim.la && cp .libs/libwim.a $T/lib/ && echo OK
cp /opt/b/src-ntfs-3g/libntfs-3g/libntfs-3g.pc $T/lib/pkgconfig/; export PKG_CONFIG_LIBDIR=$T/lib/pkgconfig EM_PKG_CONFIG_PATH=$T/lib/pkgconfig CFLAGS=-O3 LIBNTFS_3G_CFLAGS="-I$T/include/ntfs-3g -I$T/include" LIBNTFS_3G_LIBS="-L$T/lib -lntfs-3g"
cd /opt/b/src-wimlib && emconfigure ./configure --host=wasm32-unknown-linux --prefix=$T --disable-shared --enable-static --without-fuse --with-ntfs-3g && emmake make -j4 libwim.la && cp .libs/libwim.a $T/lib/ || exit 1
cd /opt/b/src-ntfs-3g/ntfsprogs && emcc -O3 -Dmain=mkntfs_main -DHAVE_CONFIG_H -I.. -I../include/ntfs-3g -c mkntfs.c -o /opt/b/mk.o || exit 1
cd /opt/b && emcc -O3 prep.c mk.o src-ntfs-3g/ntfsprogs/mkntfs-{attrdef,boot,sd,utils}.o -Isrc-wimlib/include pt/lib/libwim.a pt/lib/libntfs-3g.a -o /home/user/win64-browser/web/prep.js -sMODULARIZE -sEXPORT_NAME=PrepModule -sALLOW_MEMORY_GROWTH -sMAXIMUM_MEMORY=1GB -sWASM_BIGINT -sFORCE_FILESYSTEM -sEXPORTED_RUNTIME_METHODS=FS -sENVIRONMENT=worker -sSTACK_SIZE=1MB -sEXIT_RUNTIME=0 && echo LINKED
