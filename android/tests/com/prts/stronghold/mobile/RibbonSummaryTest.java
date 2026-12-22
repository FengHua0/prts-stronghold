package com.prts.stronghold.mobile;

import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;

public final class RibbonSummaryTest {
    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    public static void main(String[] args) throws Exception {
        String json = new String(Files.readAllBytes(Paths.get("android/tests/ribbon-summary.json")), StandardCharsets.UTF_8);
        RibbonSummary summary = RibbonSummary.parse(json);
        check("铃兰战术阵容".equals(summary.compTitle) && "铃兰".equals(summary.strategist)
                && "assets/strategies/26.png".equals(summary.avatar), "标题和相对头像");
        RibbonSummary.Covenant[] cov = summary.covenants;
        check(cov.length == 5 && "6".equals(cov[0].count) && "叙拉古".equals(cov[0].name)
                && "刚需".equals(cov[0].badge()), "保留首位刚需");
        check(cov[1].required && "已禁".equals(cov[1].badge()) && "核心".equals(cov[2].badge())
                && cov[3].badge().isEmpty(), "禁选高于刚需，普通无角标");
        check(RibbonSummary.parse("null") == null && RibbonSummary.parse("{}") == null
                && RibbonSummary.parse("{bad") == null, "清空或损坏摘要");
        JSONObject noImage = new JSONObject(json).put("avatar", "/assets/strategies/../26.png");
        check(RibbonSummary.parse(noImage.toString()).avatar.isEmpty(), "头像仅限策略家目录");
        checkWidths(summary, noImage);
        checkCard();
        System.out.println("PASS RibbonSummaryTest");
    }

    private static void checkWidths(RibbonSummary summary, JSONObject one) throws Exception {
        int[] widths = {56, 38, 46};
        RibbonSummary.Fit wide = summary.fit(true, 350, 3, 21, 22, widths, n -> 15);
        check(wide.showName && wide.visible == 3 && wide.width == 213, "宽横屏头像、短名、前三枚和 +2");
        RibbonSummary.Fit compact = summary.fit(true, 139, 3, 21, 22, widths, n -> 15);
        check(!compact.showName && compact.visible == 2 && compact.width == 139, "紧凑横屏精确容纳两枚和 +3");
        for (int available : new int[]{98, 140, 350}) {
            RibbonSummary.Fit portrait = summary.fit(false, available, 3, 21, 22, widths, n -> {
                check(n == 4, "竖屏只折叠首位之后的盟约");
                return 15;
            });
            check(!portrait.showName && portrait.visible == 1 && portrait.width == 98, "竖屏头像 + 主盟约 +4");
        }
        check(summary.fit(false, 97, 3, 21, 22, widths, n -> 15).width == 0, "差 1px 回退短标题");
        check(summary.fit(false, 74, 3, 0, 22, widths, n -> 15).width == 74, "缺头像不留空");
        for (int fixed : new int[]{230, 380}) {
            for (int screen = fixed + 22; screen <= 840; screen++) {
                int available = screen - 16 - fixed - 6;
                RibbonSummary.Fit fit = summary.fit(fixed == 380, available, 3, 21, 22, widths, n -> 15);
                check(fixed + 6 + fit.width <= screen - 16, "预留固定按钮及全部边距");
            }
        }
        one.put("covenants", new org.json.JSONArray().put(one.getJSONArray("covenants").get(0)));
        check(RibbonSummary.parse(one.toString()).fit(false, 80, 3, 21, 22, widths, n -> 15).width == 80,
                "只有一枚时绝不为 +N 留空");
    }

    private static void checkCard() {
        List<Object> removed = new ArrayList<>();
        RibbonSummary.Card<Object> card = new RibbonSummary.Card<>(removed::add);
        Object first = new Object(), second = new Object();
        check(!card.ribbonDown(true, 100), "首次点按应打开");
        card.attach(first);
        card.outside(first, 400, false);
        check(!card.open() && card.ribbonDown(true, 400) && removed.size() == 1, "OUTSIDE 先到不能重新打开");
        check(!card.ribbonDown(true, 700), "下一次点按可正常打开");
        card.attach(second);
        card.outside(first, 700, false);
        check(card.open() && card.ribbonDown(true, 780), "快速二次点按在 DOWN 就消费");
        card.outside(second, 780, true);
        check(!card.open() && removed.size() == 2, "DOWN 先到和旧窗迟到只关一次");
        card.attach(second);
        card.outside(second, 1300, false);
        check(!card.open() && removed.size() == 3, "游戏外点立即移除");
        for (int i = 0; i < 4; i++) {
            card.attach(second);
            card.sync(false, false, false, true);
            check(card.open(), "普通刷新不能收卡");
            card.sync(i == 0, i == 1, i == 2, i != 3);
            check(!card.open(), "抽屉、菜单、穿透、清阵必须卸窗");
            card.dismiss();
            check(removed.size() == 4 + i, "重复关闭幂等");
        }
        card.attach(first);
        check(!card.ribbonDown(false, 1600) && !card.open(), "右侧阵容按钮一次轻点仍可直开抽屉");
    }
}
