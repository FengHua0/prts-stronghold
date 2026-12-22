package com.prts.stronghold.mobile;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** 顶栏和简卡共用同一套芯片，所有宽度都使用当前字体实测。 */
final class RibbonViews {
    private final Context context;
    private final OverlayService.HudThemePalette pal;
    private final int font;
    private final Bitmap portrait;

    RibbonViews(Context context, OverlayService.HudThemePalette pal, int font, Bitmap portrait) {
        this.context = context;
        this.pal = pal;
        this.font = font;
        this.portrait = portrait;
    }

    private int dp(int value) {
        return Math.round(value * context.getResources().getDisplayMetrics().density);
    }

    private GradientDrawable frame(int fill, int border, int stripe) {
        Paint paint = new Paint();
        paint.setColor(stripe);
        GradientDrawable shape = new GradientDrawable() {
            @Override public void draw(Canvas canvas) {
                super.draw(canvas);
                if (stripe != 0) canvas.drawRect(0, 0, dp(3), getBounds().height(), paint);
            }
        };
        shape.setColor(fill);
        shape.setCornerRadius(dp(2));
        shape.setStroke(dp(1), border);
        return shape;
    }

    private TextView text(String value, int color, int size, boolean bold) {
        TextView view = new TextView(context);
        view.setText(value);
        view.setTextColor(color);
        view.setTextSize(TypedValue.COMPLEX_UNIT_DIP, size);
        view.setTypeface(Typeface.create("sans-serif", bold ? Typeface.BOLD : Typeface.NORMAL));
        view.setIncludeFontPadding(false);
        view.setGravity(Gravity.CENTER_VERTICAL);
        return view;
    }

    private LinearLayout row() {
        LinearLayout view = new LinearLayout(context);
        view.setGravity(Gravity.CENTER_VERTICAL);
        return view;
    }

    private void append(LinearLayout row, View child, int gap) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-2, -2);
        if (row.getChildCount() > 0) params.leftMargin = gap;
        row.addView(child, params);
    }

    private ImageView avatar(int size) {
        ImageView image = new ImageView(context);
        image.setImageBitmap(portrait);
        image.setScaleType(ImageView.ScaleType.CENTER_CROP);
        image.setLayoutParams(new LinearLayout.LayoutParams(size, size));
        return image;
    }

    private LinearLayout chip(RibbonSummary.Covenant cov, boolean detail) {
        int color = cov.hit ? pal.danger : cov.required ? pal.gold : cov.core ? pal.accent : pal.textSec;
        LinearLayout chip = row();
        boolean marked = cov.hit || cov.required || cov.core;
        chip.setBackground(frame(pal.trackBg, marked ? color : pal.line, cov.required ? color : 0));
        int pad = dp(detail ? 5 : 3);
        chip.setPadding(pad + (cov.required ? dp(3) : 0), dp(3), pad, dp(3));
        int size = detail ? font + 1 : font;
        if (!cov.count.isEmpty()) {
            TextView count = text(cov.count, color, size, true);
            if (cov.hit) count.getPaint().setStrikeThruText(true);
            append(chip, count, 0);
        }
        TextView name = text(cov.name, cov.hit ? pal.danger : pal.text, size, false);
        if (!detail) name.setSingleLine();
        if (cov.hit) name.getPaint().setStrikeThruText(true);
        append(chip, name, dp(2));
        if (detail && !cov.badge().isEmpty()) {
            TextView badge = text(cov.badge(), color, font - 1, true);
            badge.setSingleLine();
            append(chip, badge, dp(4));
        }
        return chip;
    }

    private static int width(View view) {
        view.measure(View.MeasureSpec.UNSPECIFIED, View.MeasureSpec.UNSPECIFIED);
        return view.getMeasuredWidth();
    }

    boolean fillStrip(LinearLayout strip, RibbonSummary summary, int available, boolean landscape) {
        strip.removeAllViews();
        int gap = dp(3);
        int imageWidth = portrait == null ? 0 : dp(21);
        TextView name = text(summary.strategist, pal.text, font, true);
        name.setSingleLine();
        name.setEllipsize(TextUtils.TruncateAt.END);
        name.setMaxWidth(dp(76));
        int total = summary.covenants.length;
        View[] chips = new View[Math.min(total, landscape ? 3 : 1)];
        int[] widths = new int[chips.length];
        for (int i = 0; i < chips.length; i++) {
            chips[i] = chip(summary.covenants[i], false);
            widths[i] = width(chips[i]);
        }
        TextView more = text("", pal.textSec, font, true);
        RibbonSummary.Fit fit = summary.fit(landscape, available, gap, imageWidth, width(name), widths, n -> {
            more.setText("+" + n);
            return width(more);
        });
        if (fit.width == 0) return false;
        if (imageWidth > 0) strip.addView(avatar(imageWidth));
        if (fit.showName) append(strip, name, gap);
        for (int i = 0; i < fit.visible; i++) append(strip, chips[i], gap);
        if (total > fit.visible) append(strip, more, gap);
        strip.setContentDescription(summary.compTitle + "，盟约详情");
        return true;
    }

    void fillCard(LinearLayout card, RibbonSummary summary, int cardWidth, Runnable close) {
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(frame(pal.solidBg, pal.border, pal.accent));
        card.setPadding(dp(11), dp(8), dp(8), dp(6));
        card.setElevation(dp(10));
        int innerWidth = cardWidth - card.getPaddingLeft() - card.getPaddingRight();
        ScrollView scroll = new ScrollView(context);
        LinearLayout content = new LinearLayout(context);
        content.setOrientation(LinearLayout.VERTICAL);
        scroll.addView(content, -1, -2);
        card.addView(scroll, new LinearLayout.LayoutParams(-1, -2, 1));

        LinearLayout head = row();
        if (portrait != null) head.addView(avatar(dp(30)));
        if (!summary.strategist.isEmpty()) {
            TextView strategist = text(summary.strategist, pal.accent, font + 2, true);
            strategist.setMaxWidth(innerWidth / 3);
            append(head, strategist, dp(6));
        }
        append(head, text(summary.compTitle, pal.text, font + 1, true), dp(7));
        content.addView(head, -1, -2);

        int gap = dp(5), used = 0;
        LinearLayout line = row();
        StringBuilder banned = new StringBuilder();
        for (RibbonSummary.Covenant cov : summary.covenants) {
            View chip = chip(cov, true);
            int w = width(chip);
            if (used == 0 || used + gap + w > innerWidth) {
                line = row();
                line.setPadding(0, dp(6), 0, 0);
                content.addView(line, -1, -2);
                used = 0;
            }
            append(line, chip, gap);
            used += (used == 0 ? 0 : gap) + w;
            if (cov.hit) {
                if (banned.length() > 0) banned.append("、");
                banned.append(cov.name);
            }
        }
        if (banned.length() > 0) {
            TextView warning = text("禁选冲突：" + banned + "本局不可用", pal.danger, font, true);
            warning.setBackground(frame(pal.cardBg, pal.line, pal.danger));
            warning.setPadding(dp(8), dp(5), dp(5), dp(5));
            LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
            params.topMargin = dp(7);
            content.addView(warning, params);
        }
        TextView button = text("收起", pal.accent, font + 1, true);
        button.setGravity(Gravity.CENTER);
        button.setBackground(frame(pal.trackBg, pal.accent, 0));
        button.setOnClickListener(v -> close.run());
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(dp(64), dp(32));
        params.gravity = Gravity.END;
        params.topMargin = dp(7);
        card.addView(button, params);
    }
}
