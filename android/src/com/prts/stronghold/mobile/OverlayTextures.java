package com.prts.stronghold.mobile;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Same bounded ROI bank and zero-mean normalized correlation as the Windows watcher. */
final class OverlayTextures {
    static final String PATH = "catalog/overlay-textures.json";
    static final OverlayTextures EMPTY = new OverlayTextures(new Patch[0], 0, 0, 0);
    private final Patch[] bank;
    final int fastMs, steadyMs, burstMs;

    private OverlayTextures(Patch[] bank, int fast, int steady, int burst) {
        this.bank = bank;
        fastMs = fast;
        steadyMs = steady;
        burstMs = burst;
    }

    private static int bounded(Object value, int min, int max) throws IOException {
        if (!(value instanceof Integer) || (int)value < min || (int)value > max) throw new IOException("texture range");
        return (int)value;
    }

    static OverlayTextures read(InputStream stream) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[2048];
        for (int n; (n = stream.read(buf)) != -1;) {
            if (out.size() + n > 32768) throw new IOException("texture size");
            out.write(buf, 0, n);
        }
        try {
            JSONObject config = new JSONObject(new String(out.toByteArray(), StandardCharsets.UTF_8));
            bounded(config.get("schema"), 1, 1);
            if (Boolean.FALSE.equals(config.get("enabled"))) return EMPTY;
            if (!Boolean.TRUE.equals(config.get("enabled"))) throw new IOException("texture switch");
            JSONArray rows = config.getJSONArray("templates");
            Patch[] bank = new Patch[bounded(rows.length(), 1, 8)];
            for (int i = 0; i < bank.length; i++) bank[i] = new Patch(rows.getJSONArray(i));
            return new OverlayTextures(bank, bounded(config.get("fastMs"),80,200),
                bounded(config.get("steadyMs"),200,500), bounded(config.get("burstMs"),200,1200));
        } catch (JSONException | IllegalArgumentException malformed) {
            throw new IOException("invalid textures", malformed);
        }
    }

    // A single bright caption cannot veto the board. Require a primary and another
    // label, or a complete independent center banner. Scratch space is reused.
    enum Match { CLEAR, DETAIL, POPUP }

    synchronized Match classify(ByteBuffer pixels, int width, int height, int stride, int pixel, int left, int gameW) {
        double scale = Math.min(gameW / 1200.0, height / 675.0);
        boolean primary = false, first = true, detail = false;
        for (Patch patch : bank) {
            if (patch.banner) {
                if (patch.match(pixels,width,height,stride,pixel,left,0,gameW/384.0,height/216.0)) return Match.POPUP;
            } else if (first) {
                first = false;
                primary = patch.match(pixels,width,height,stride,pixel,left,height*0.5,scale,scale);
            } else if (primary && !detail) {
                detail = patch.match(pixels,width,height,stride,pixel,left,height*0.5,scale,scale);
            }
        }
        return detail ? Match.DETAIL : Match.CLEAR;
    }

    private static final class Patch {
        final boolean banner;
        final int x,y,w,h,step,rx,ry,pitch;
        final double threshold;
        final byte[] reference, gray;
        final long sum, variance;

        Patch(JSONArray row) throws JSONException, IOException {
            if (row.length() != 10) throw new IOException("texture fields");
            banner = bounded(row.get(0),0,1) == 1;
            x = bounded(row.get(1),0,1200);
            y = bounded(row.get(2),-330,330);
            w = bounded(row.get(3),4,48);
            h = bounded(row.get(4),4,16);
            step = bounded(row.get(5),1,4);
            rx = bounded(row.get(6),0,8);
            ry = bounded(row.get(7),0,12);
            int score = bounded(row.get(8),35,99);
            threshold = score * score / 10000.0;
            reference = Base64.getDecoder().decode(row.getString(9));
            if (reference.length != w*h) throw new IOException("texture length");
            pitch = w*step+2*rx;
            gray = new byte[pitch*(h*step+2*ry)];
            long total=0, sq=0;
            for (byte b : reference) { int v=b&255; total+=v; sq+=v*v; }
            sum=total;
            variance=reference.length*sq-sum*sum;
        }

        boolean match(ByteBuffer pixels,int width,int height,int stride,int pixel,double ox,double oy,double sx,double sy) {
            double left=ox+(x-rx)*sx, top=oy+(y-ry)*sy;
            if (variance<=0 || left<0 || top<0 || left+(pitch-1)*sx+0.5>=width
                    || top+(gray.length/pitch-1)*sy+0.5>=height) return false;
            for (int k=0; k<gray.length; k++) {
                int off=(int)(top+(k/pitch)*sy+0.5)*stride+(int)(left+(k%pitch)*sx+0.5)*pixel;
                gray[k]=(byte)(((pixels.get(off)&255)+2*(pixels.get(off+1)&255)+(pixels.get(off+2)&255))/4);
            }
            int n=reference.length;
            for (int j=0; j<=2*ry; j++) for (int i=0; i<=2*rx; i++) {
                int total=0,sq=0,dot=0,t=0;
                for (int a=0; a<h; a++) {
                    int start=(j+a*step)*pitch+i;
                    for (int b=0; b<w; b++) {
                        int v=gray[start+b*step]&255;
                        total+=v; sq+=v*v; dot+=v*(reference[t++]&255);
                    }
                }
                long vv=(long)n*sq-(long)total*total, cross=(long)n*dot-total*sum;
                if (vv>16L*n*n && cross>0 && (double)cross*cross>=threshold*vv*variance) return true;
            }
            return false;
        }
    }
}
