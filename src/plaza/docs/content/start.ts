import type { Article } from './schema';

export const start: Article[] = [
  {
    slug: 'choose', title: '我该选哪个版本？', scope: '全平台',
    intro: '想按阵容逐回合跟打，选完整版；只看战报和追牌，选 Lite。查阵容、看图鉴直接用网页。',
    aliases: ['版本对比', '区别', '下哪个', '安装包', '苹果', 'iOS', 'iPad', '新手入门'],
    sections: [
      {
        id: 'compare', title: '版本对照',
        entries: [
          ['Windows 完整版', '战术跟打、战报、商店描框、阵容工坊和趣味工具都在电脑端。'],
          ['安卓完整版', '在游戏上方看攻略、查战报和追牌。能导入阵容，不在手机上编辑阵容。'],
          ['电脑和安卓 Lite', '保留实时战报、出怪预告和自选商店描框，省去攻略与工坊。'],
          ['网页广场', '免安装查阵容和图鉴，电脑浏览器还可在线配阵。网页不会直接读取本机对局。'],
        ],
        note: '已有电脑或安卓设备在采集对局时，另一台手机、平板也能用浏览器当副屏。',
        links: [['连接无线副屏', '/docs/companion']],
      },
      {
        id: 'download', title: '选择安装包',
        entries: [
          ['Windows 10 / 11，64 位', '找 Win64 的 .exe，选 Full 或 Lite，不要下载 Source code。'],
          ['Android 8.0 及以上', '下载 Android 的 .apk。文件名带 Lite 的是纯净版。'],
        ],
        warning: '安卓旧用户先核对签名和备份，再决定是否卸载。',
        links: [['安卓换签与备份', '/docs/update#android'], ['发行记录', 'https://github.com/Tenkinoko-Hen/prts-stronghold/releases']],
      },
    ],
    related: ['windows', 'android', 'lite', 'web'],
  },
  {
    slug: 'windows', start: 'windows', title: 'Windows 完整版', scope: 'Windows · 完整版',
    intro: '在电脑上接入第一局，核对禁选并跟打。适用于明日方舟 PC 客户端、MuMu 和雷电模拟器。',
    aliases: ['电脑', 'PC', '模拟器', '官服', 'win64', 'exe', '首次运行'],
    sections: [
      {
        id: 'install', title: '第一次打开',
        steps: [
          '把 Win64 完整版放到有写入权限的固定文件夹，运行程序。实时采集需要管理员权限。',
          '打开「03 实时战报」。提示「未检测到 Npcap 驱动」时，点「一键安装 Npcap 1.80」，装好后点「重新检测」。',
          '启动游戏。多开时先只保留要玩的游戏窗口，方便核对场次。',
        ],
        note: '没有 Npcap 也能查看资料，但开局禁选、队友信息和首领统计可能不完整。',
      },
      {
        id: 'first', title: '开一局卫戍协议',
        text: '进入「01 战术跟打」，对照游戏核对受限盟约。没自动同步时手动勾选，或在盟约总览界面识别。选中阵容后查看本回合建议。',
        note: '进备战后，「03 实时战报」的回合与游戏一致，血量和席位开始更新，才算接上本局。只看到 R1 攻略还不算。',
      },
      {
        id: 'live', title: '不切窗口也能跟打',
        text: '单屏可打开顶部「悬浮窗」，模拟器可试「侧边抽屉」。有平板时点「副屏」扫码。结算后在「实时战报」选中刚打完的对局，确认记录再导出。',
        links: [['检查 Windows 采集', '/docs/no-report#windows']],
      },
    ],
    related: ['guide', 'shop', 'no-report'],
  },
  {
    slug: 'android', start: 'android', title: '安卓完整版', scope: 'Android · 完整版',
    intro: '进局前开启本机实时抓包，再打开悬浮助手。只翻攻略时可以不开启实时采集。',
    aliases: ['Android', 'apk', '手机', '首次启动', '悬浮球', '安装权限'],
    sections: [
      {
        id: 'check', title: '先看首页体检',
        text: '核对悬浮窗权限和 VPN 占用。实时抓包使用本地 VPN，不能和占用同一通道的加速器同时工作。装有多个游戏版本时，确认选中了这次要玩的版本。',
        links: [['旧版升级与备份', '/docs/update#android']],
      },
      {
        id: 'start', title: '进局前完成两步',
        steps: [
          '点「① 开启本机实时抓包」，确认系统 VPN 请求。中途切换可能让游戏短暂重连。',
          '点「② 开启悬浮助手 · 进入游戏」。若跳转到系统设置，允许应用显示在其他应用上层，再返回开启。',
        ],
        note: '进入卫戍协议，点顶栏展开抽屉。核对禁选，选择或导入阵容。当前回合和席位开始更新后即可跟打。',
      },
      {
        id: 'ball', title: '收球与展开',
        text: '点「收球」缩成悬浮球。单击球回到顶栏，再点顶栏展开抽屉。收球后可以分别设置是否保留左框和商店框。',
        links: [['收球后保留商店框', '/docs/overlay#ball']],
      },
    ],
    related: ['permissions', 'overlay', 'guide'],
  },
  {
    slug: 'lite', start: 'lite', title: 'Lite 纯净版', scope: 'Windows / Android · Lite',
    intro: '不用选阵，进局看实况、出怪和战报，也可以自己指定商店要亮的牌。',
    aliases: ['轻量版', '战报仪', '安卓Lite', '电脑Lite', '简洁版', '战报版'],
    sections: [
      {
        id: 'windows', title: '电脑上用 Lite',
        steps: [
          '启动文件名带 Lite 的 Win64 程序。确认管理员权限，缺少驱动时按提示安装 Npcap。',
          '进入卫戍对局，确认当前场次的回合在更新。点「牌库」看余量，或从系统菜单打开「商店描框与位置校准」。',
          '战后选中这局，点「导出」，选择 HTML 文档或 PNG 长图。',
        ],
      },
      {
        id: 'android', title: '安卓上用 Lite',
        steps: [
          '首页开启本机实时抓包，确认本地 VPN 请求。点「开启悬浮战报仪 · 进入游戏」，按系统提示授予悬浮窗权限。',
          '点顶栏展开抽屉，用「实况」核对当前回合和血量，「出怪」查波次，「战报」回看整局。',
        ],
        links: [['有权限但没有数据', '/docs/no-report#android']],
      },
      {
        id: 'scope', title: '和完整版有什么区别？',
        text: 'Lite 没有战术跟打、阵容工坊和桌面盟约识图。想跟随攻略追牌，请选完整版。两个产品的本地记录分开保存。',
        links: [['自由选牌', '/docs/shop#target']],
      },
    ],
    related: ['report', 'shop', 'companion'],
  },
  {
    slug: 'web', start: 'web', title: '网页广场', scope: '手机 / 电脑浏览器',
    intro: '免安装查阵容、图鉴和周报。编辑阵容请用电脑浏览器。',
    aliases: ['网站', '免下载', '资料库', '赛季', '没有配阵'],
    sections: [
      {
        id: 'browse', title: '从阵容查到干员',
        text: '在阵容广场按禁选、盟约或干员筛选，点进阵容看逐回合思路。查技能、装备和转职可转到图鉴。默认看序列 I，找历史方案时切换到序列 0。',
        links: [['阵容广场', '/plaza'], ['卫戍图鉴', '/wiki']],
      },
      {
        id: 'edit', title: '在线配阵与分享',
        text: '在电脑浏览器选择战场、布置干员并填写阶段安排。生成短码后，可在完整版导入跟打。手机网页可查阅阵容，不能编辑。',
        links: [['在线配阵', '/workshop']],
      },
      {
        id: 'meta', title: '环境周报与留言',
        text: '按序列、模式和难度筛选周报，比较胜率时一起看样本量。登录社区账号后，可在留言板发表建议、附议或提交私密工单。',
        links: [['环境周报', '/meta'], ['留言板', '/board']],
      },
    ],
    related: ['workshop', 'guide', 'support'],
  },
];
