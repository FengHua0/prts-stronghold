package com.prts.stronghold.mobile;
// 青逝痕 Tenkinoko 制作

import android.app.Activity;
import android.content.Intent;
import android.net.VpnService;
import android.os.Bundle;
import android.widget.Toast;

/** 向系统申请免 Root 本机 VPN 授权并启动 StrongholdVpnService。 */
public final class VpnPermissionActivity extends Activity {
    private static final int REQUEST_VPN = 4102;
    private boolean forceTakeover;

    private boolean isLiteMode() {
        try {
            return getPackageName().contains("telemetry") || !getResources().getBoolean(R.bool.covenant_scan_enabled);
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        forceTakeover = getIntent() != null
            && getIntent().getBooleanExtra(StrongholdVpnService.EXTRA_FORCE_TAKEOVER, false);
        // 系统会把已发起的确认结果交给重建后的 Activity，保留接管选项并等待原请求。
        if (savedInstanceState != null) return;
        if (!forceTakeover && StrongholdVpnService.blockExternalVpn(this)) {
            Toast.makeText(this, StrongholdVpnService.VPN_CONFLICT, Toast.LENGTH_LONG).show();
            finish();
            return;
        }
        BattleCaptureState.setStatus(false, "permission", "等待确认系统本机抓包授权…");
        Intent prepare = null;
        try {
            prepare = VpnService.prepare(this);
        } catch (RuntimeException error) {
            String msg = "当前系统不支持本机抓包服务";
            BattleCaptureState.setStatus(false, "error", msg);
            Toast.makeText(this, msg, Toast.LENGTH_LONG).show();
            finish();
            return;
        }
        if (prepare == null) {
            launchService();
            finish();
            return;
        }
        try {
            startActivityForResult(prepare, REQUEST_VPN);
        } catch (RuntimeException error) {
            String msg = "无法弹出系统 VPN 授权框，请在系统设置中允许本应用后台弹窗或从主页开启";
            BattleCaptureState.setStatus(false, "error", msg);
            Toast.makeText(this, msg, Toast.LENGTH_LONG).show();
            finish();
        }
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_VPN) {
            if (resultCode == RESULT_OK) {
                launchService();
            } else {
                String msg = isLiteMode()
                    ? "已取消本机抓包授权，可稍后在主页重新开启实时战报"
                    : "已取消本机抓包授权，可继续使用纯离线攻略";
                BattleCaptureState.setStatus(false, "idle", msg);
                Toast.makeText(this, msg, Toast.LENGTH_LONG).show();
            }
        }
        finish();
    }

    private void launchService() {
        Intent svc = new Intent(this, StrongholdVpnService.class)
            .setAction(StrongholdVpnService.ACTION_START)
            .putExtra(StrongholdVpnService.EXTRA_FORCE_TAKEOVER, forceTakeover);
        try {
            startForegroundService(svc);
        } catch (RuntimeException error) {
            String msg = "无法启动本机抓包服务，请检查系统后台运行/电池优化权限或从主页重试";
            BattleCaptureState.setStatus(false, "error", msg);
            Toast.makeText(this, msg, Toast.LENGTH_LONG).show();
        }
    }
}
