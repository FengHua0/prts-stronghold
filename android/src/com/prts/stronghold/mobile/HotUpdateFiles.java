package com.prts.stronghold.mobile;

import java.io.*;
import java.net.*;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.zip.*;
import java.util.regex.Pattern;
import java.util.regex.Matcher;

final class HotUpdateFiles {
    static final int LIMIT = 30 * 1024 * 1024;
    static final int MAX_PATCH_FILES = 2000;
    private static final Set<String> HOSTS = new HashSet<>(Arrays.asList(
        "api.prts325.top", "cdn.prts325.top",
        "cdn.arknightsprts.ggff.net", "api.arknightsprts.ggff.net",
        "prts-stronghold-hot.oss-cn-hangzhou.aliyuncs.com",
        "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"
    ));
    private static final Pattern BAD_PART = Pattern.compile("[\\p{Cntrl}:<>\"|?*]|[. ]$|^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\\.|$)", Pattern.CASE_INSENSITIVE);

    interface Progress { void bytes(int count); }
    @FunctionalInterface
    interface Attempt { byte[] run() throws IOException; }
    static final class NonRetryableException extends IOException {
        NonRetryableException(String message) { super(message); }
    }
    static boolean allowed(String raw) {
        try {
            URI uri = new URI(raw);
            return "https".equalsIgnoreCase(uri.getScheme()) && uri.getRawUserInfo() == null && uri.getHost() != null
                && HOSTS.contains(uri.getHost().toLowerCase(Locale.ROOT));
        } catch (Exception invalid) { return false; }
    }

    static byte[] downloadWithRetry(Attempt op, int maxAttempts, long backoffMs, Progress progress) throws IOException {
        int total = Math.max(1, maxAttempts);
        for (int attempt = 1; ; attempt++) {
            try {
                return op.run();
            } catch (NonRetryableException e) {
                throw e;
            } catch (IOException e) {
                if (attempt >= total) throw e;
                if (progress != null) progress.bytes(0);
                if (backoffMs > 0) {
                    try {
                        Thread.sleep(backoffMs);
                    } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                        throw new IOException("下载已中断", ie);
                    }
                }
            }
        }
    }

    static List<String> buildCandidateUrls(String raw) {
        List<String> candidates = new ArrayList<>();
        try {
            URI uri = new URI(raw);
            String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
            List<String> orderedHosts = new ArrayList<>();
            // 存量 v3.0.0 清单兼容 ggff.net，新版底壳优先直连 api.prts325.top 避免国内首跳重置
            if ("cdn.arknightsprts.ggff.net".equals(host)) {
                orderedHosts.add("api.prts325.top");
                orderedHosts.add("api.arknightsprts.ggff.net");
                orderedHosts.add("cdn.arknightsprts.ggff.net");
            } else if ("api.arknightsprts.ggff.net".equals(host)) {
                orderedHosts.add("api.prts325.top");
                orderedHosts.add("api.arknightsprts.ggff.net");
            } else if ("cdn.prts325.top".equals(host)) {
                orderedHosts.add("cdn.prts325.top");
                orderedHosts.add("api.prts325.top");
                orderedHosts.add("api.arknightsprts.ggff.net");
            } else if ("api.prts325.top".equals(host)) {
                orderedHosts.add("api.prts325.top");
                orderedHosts.add("api.arknightsprts.ggff.net");
            }
            if (orderedHosts.isEmpty()) {
                candidates.add(raw);
            } else {
                for (String altHost : orderedHosts) {
                    URI alt = new URI(uri.getScheme(), uri.getRawUserInfo(), altHost, uri.getPort(),
                        uri.getRawPath(), uri.getRawQuery(), uri.getRawFragment());
                    String altStr = alt.toString();
                    if (!candidates.contains(altStr)) candidates.add(altStr);
                }
            }
        } catch (Exception ignored) {
            candidates.add(raw);
        }
        return candidates;
    }

    static byte[] download(String raw, int limit, Progress progress, long deadline) throws IOException {
        return download(raw, limit, progress, deadline, url -> (HttpURLConnection) url.openConnection());
    }

    // 阻塞的 read 和 disconnect 可能争用同一把锁。取消后由读取线程在 finally 中自行断开。
    static byte[] download(String raw, int limit, Progress progress, long deadline, ConnectionFactory connections) throws IOException {
        checkInterrupted();
        FutureTask<byte[]> request = new FutureTask<>(() -> downloadCandidate(raw, limit, progress, deadline, false, connections));
        new Thread(request, "hot-update-http").start();
        try {
            return request.get(deadline - System.nanoTime(), TimeUnit.NANOSECONDS);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new InterruptedIOException("下载已中断");
        } catch (TimeoutException timeout) {
            throw new SocketTimeoutException("下载超时，请重试");
        } catch (ExecutionException failed) {
            Throwable cause = failed.getCause();
            if (cause instanceof IOException) throw (IOException) cause;
            throw new IllegalStateException(cause);
        } finally {
            request.cancel(true);
        }
    }

    static void checkInterrupted() throws InterruptedIOException {
        if (Thread.currentThread().isInterrupted()) throw new InterruptedIOException("下载已中断");
    }

    static byte[] downloadManifest(String raw, int limit) throws IOException {
        return downloadCandidate(raw, limit, null, System.nanoTime() + 3_500_000_000L, true, url -> (HttpURLConnection) url.openConnection());
    }

    interface ConnectionFactory { HttpURLConnection open(URL url) throws IOException; }
    static byte[] downloadCandidate(String raw, int limit, Progress progress, long deadline, boolean manifest, ConnectionFactory connections) throws IOException {
        if (!allowed(raw)) throw new NonRetryableException("更新地址不受信任");
        URL url = new URL(raw);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        int redirects = 0, resumes = 0;
        long expectedTotal = -1;
        while (true) {
            checkInterrupted();
            long remainingMs = (deadline - System.nanoTime()) / 1_000_000L;
            if (remainingMs <= 0) throw new IOException("下载超时，请重试");
            if (!allowed(url.toString())) throw new NonRetryableException("更新地址不受信任");
            HttpURLConnection c = connections.open(url);
            int offset = out.size();
            try {
                checkInterrupted();
                c.setInstanceFollowRedirects(false);
                c.setConnectTimeout((int)Math.min(8000L, remainingMs));
                c.setReadTimeout((int)Math.min(15000L, remainingMs));
                c.setRequestProperty("Accept-Encoding", manifest ? "gzip" : "identity");
                if (!manifest && offset > 0) c.setRequestProperty("Range", "bytes=" + offset + "-");
                int status = c.getResponseCode();
                checkInterrupted();
                if (status >= 300 && status < 400) {
                    String location = c.getHeaderField("Location");
                    if (location == null) throw new NonRetryableException("重定向缺少地址");
                    if (++redirects > 5) throw new NonRetryableException("更新地址重定向过多");
                    url = new URL(url, location);
                    continue;
                }
                long length = c.getContentLengthLong();
                if (status == 206 && !manifest && offset > 0) {
                    Matcher range = Pattern.compile("bytes (\\d+)-(\\d+)/(\\d+)").matcher(Objects.toString(c.getHeaderField("Content-Range"), ""));
                    if (!range.matches()) throw new NonRetryableException("无效的续传范围");
                    try {
                        long start = Long.parseLong(range.group(1)), end = Long.parseLong(range.group(2)), total = Long.parseLong(range.group(3));
                        if (start != offset || end < start || end >= total || total > limit || (expectedTotal >= 0 && expectedTotal != total)
                            || (length >= 0 && length != end - start + 1)) throw new NonRetryableException("无效的续传范围");
                        expectedTotal = total;
                        length = end - start + 1;
                    } catch (NumberFormatException invalid) { throw new NonRetryableException("无效的续传范围"); }
                } else if (status == 200) {
                    if (offset > 0) {
                        out.reset(); offset = 0;
                        if (progress != null) progress.bytes(0);
                    }
                    expectedTotal = manifest ? -1 : length;
                } else if (status == 416 && !manifest && offset > 0 && ++resumes <= 2) {
                    out.reset();
                    if (progress != null) progress.bytes(0);
                    continue;
                } else {
                    throw new NonRetryableException("更新请求失败 (HTTP " + status + ")");
                }
                if (!manifest && length > limit - offset) throw new NonRetryableException("下载超过大小限制");
                String encoding = Objects.toString(c.getContentEncoding(), "").toLowerCase(Locale.ROOT);
                if (!manifest && !encoding.isEmpty() && !encoding.equals("identity")) throw new NonRetryableException("非法补丁编码");
                try (InputStream rawStream = c.getInputStream();
                     InputStream in = manifest && encoding.contains("gzip") ? new GZIPInputStream(rawStream) : rawStream) {
                    byte[] buffer = new byte[16384];
                    while (true) {
                        checkInterrupted();
                        int n = in.read(buffer);
                        checkInterrupted();
                        if (System.nanoTime() >= deadline) throw new IOException("下载超时，请重试");
                        if (n == -1) break;
                        if ((long) out.size() + n > limit) throw new NonRetryableException("下载超过大小限制");
                        out.write(buffer, 0, n);
                        if (progress != null) progress.bytes(out.size());
                    }
                    if (!manifest && ((length >= 0 && out.size() - offset != length) || (expectedTotal >= 0 && out.size() != expectedTotal))) {
                        throw new EOFException("下载中断");
                    }
                    return out.toByteArray();
                }
            } catch (NonRetryableException error) {
                throw error;
            } catch (IOException error) {
                // 尚未收到字节时交给外层切源；只在本源内续传已收到的片段。
                if (manifest || out.size() == 0 || ++resumes > 2 || System.nanoTime() >= deadline
                    || Thread.currentThread().isInterrupted()) throw error;
            } finally { c.disconnect(); }
        }
    }

    static File child(File root, String name) throws IOException {
        if (name.contains("\\")) throw new IOException("非法资源路径");
        for (String part : name.split("/", -1)) {
            if (part.isEmpty() || part.contains("..") || BAD_PART.matcher(part).find()) throw new IOException("非法资源路径");
        }
        File path = new File(root, name);
        if (!path.getCanonicalFile().equals(new File(root.getCanonicalFile(), name))
            || !path.getCanonicalPath().startsWith(root.getCanonicalPath() + File.separator)) throw new IOException("非法资源路径");
        return path;
    }

    static void extract(byte[] bytes, File dest) throws IOException {
        if (bytes.length > LIMIT) throw new IOException("补丁超过大小限制");
        Files.createDirectories(dest.toPath());
        Path archive = Files.createTempFile(dest.toPath().getParent(), "patch-", ".zip");
        try {
            Files.write(archive, bytes);
            try (ZipFile zip = new ZipFile(archive.toFile())) {
                if (zip.size() > MAX_PATCH_FILES) throw new IOException("补丁文件过多");
                Set<String> seen = new HashSet<>();
                Map<String,String> spellings = new HashMap<>();
                int total = 0;
                byte[] buffer = new byte[16384];
                Enumeration<? extends ZipEntry> entries = zip.entries();
                while (entries.hasMoreElements()) {
                    ZipEntry entry = entries.nextElement();
                    String name = entry.getName();
                    if (entry.isDirectory()) name = name.substring(0, name.length() - 1);
                    File file = child(dest, name);
                    if (!seen.add(name.toLowerCase(Locale.ROOT))) throw new IOException("补丁存在重复路径");
                    for (String prefix = name;; prefix = prefix.substring(0, prefix.lastIndexOf('/'))) {
                        String previous = spellings.put(prefix.toLowerCase(Locale.ROOT), prefix);
                        if (previous != null && !previous.equals(prefix)) throw new IOException("补丁路径大小写冲突");
                        if (!prefix.contains("/")) break;
                    }
                    if (entry.getSize() > LIMIT - total) throw new IOException("补丁解压超过大小限制");
                    if (entry.isDirectory()) {
                        if (entry.getSize() != 0) throw new IOException("非法目录项");
                        Files.createDirectories(file.toPath());
                        continue;
                    }
                    Files.createDirectories(file.toPath().getParent());
                    CRC32 crc = new CRC32();
                    int size = 0;
                    try (InputStream in = zip.getInputStream(entry);
                         OutputStream out = Files.newOutputStream(file.toPath(), StandardOpenOption.CREATE_NEW)) {
                        int n;
                        while ((n = in.read(buffer)) != -1) {
                            total += n;
                            size += n;
                            if (total > LIMIT) throw new IOException("补丁解压超过大小限制");
                            crc.update(buffer, 0, n);
                            out.write(buffer, 0, n);
                        }
                    } catch (IOException io) {
                        String msg = io.getMessage() == null ? "" : io.getMessage().toLowerCase(Locale.ROOT);
                        if (msg.contains("enospc") || msg.contains("no space left")) {
                            throw new IOException("手机存储空间不足，请清理后重试");
                        }
                        throw io;
                    }
                    if (size != entry.getSize() || crc.getValue() != entry.getCrc()) throw new IOException("补丁文件损坏");
                }
            }
        } finally { Files.deleteIfExists(archive); }
    }

    static void atomicWrite(File file, byte[] data) throws IOException {
        Path dir = file.toPath().getParent();
        Files.createDirectories(dir);
        Path temp = Files.createTempFile(dir, "update-", ".tmp");
        try {
            Files.write(temp, data);
            try {
                Files.move(temp, file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            } catch (AtomicMoveNotSupportedException unsupported) {
                Files.move(temp, file.toPath(), StandardCopyOption.REPLACE_EXISTING);
            }
        } finally { Files.deleteIfExists(temp); }
    }
    static void removeSlot(File file) {
        File[] children = Files.isSymbolicLink(file.toPath()) ? null : file.listFiles();
        if (children != null) for (File child : children) removeSlot(child);
        file.delete();
    }
}
