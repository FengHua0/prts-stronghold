import type { Article, GuideStep, Media, PlatformGuide } from './schema';

// 同一张图在上手、排障和单问中共用尺寸、图注与路径。
function figure(src: `/assets/docs/${string}.webp`, caption: string): NonNullable<Media['images']> {
  return [{ src, caption: `程序模拟图｜${caption}`, width: 1680, height: 1020 }];
}

export const figures = {
  pc: figure('/assets/docs/windows/first-sync.webp', 'Windows 完整版：从「自动监测中 · 待开局」到「记录中 · R05」，在 03 实时战报核对当前场次。'),
  emulator: figure('/assets/docs/no-report/emulator.webp', '模拟器：在 PRTS 主窗口打开战报采集诊断，核对客户端和采集通道，对比两次下行读数。'),
  switches: figure('/assets/docs/overlay/switches.webp', '只开商店框：电脑关左标，安卓关队友标记。问号可打开画面开关与使用说明。'),
  rescan: figure('/assets/docs/guide/rescan.webp', '电脑完整版：20/26 是已读范围。滚动补扫后，在主窗口或 MuMu 抽屉核对禁选。'),
  copy: figure('/assets/docs/workshop/copy.webp', '电脑配阵：从已保存阵容复制，或把正在编辑的内容另存为副本，再回本地库核对两份记录。'),
  notices: figure('/assets/docs/update/announcements.webp', '公告中心：选择历史公告，核对平台和日期，点「标为已读」后确认状态变化。'),
  ticket: figure('/assets/docs/support/private.webp', '网页留言板：切到仅站长可见，核对私密投递按钮，回到自己的工单列表看回复。'),
  driver: figure('/assets/docs/windows/npcap.webp', '未检测到 Npcap 驱动：一键安装 Npcap 1.80、浏览器下载、本地安装包和重新检测。'),
  exit: figure('/assets/docs/windows/tray-exit.webp', 'Windows：顶栏菜单退出软件、Lite 托盘右键退出，以及修改右上角关闭按钮的行为。'),
  android: figure('/assets/docs/android/permissions.webp', '安卓完整版首页：多服切换、本机实时抓包和悬浮助手。'),
  gameSpace: figure('/assets/docs/permissions/game-space.webp', '安卓游戏手机：关双网加速、检查权限并锁住后台，完整版横屏识别盟约。系统选项以机型为准。'),
  pcBar: figure('/assets/docs/overlay/windows-ribbon.webp', '电脑完整版：从 PRTS 拖动，悬停看金框刚需、推荐人数与 +1，展开后切换停靠位置。'),
  phoneBar: figure('/assets/docs/overlay/android-ribbon.webp', '安卓完整版：横屏点阵容开抽屉，竖屏看首枚盟约和 +3，点头像或盟约看简卡。'),
  ball: figure('/assets/docs/overlay/keep-left.webp', '安卓收球后保留左框、关闭商店框。图中顶栏为完整版。'),
  shop: figure('/assets/docs/no-frame/shop-check.webp', '以 Windows 完整版为例：核对回合、开启描框、对照「核心」和「差1精锐」标记。'),
  status: figure('/assets/docs/no-frame/shop-status.webp', '电脑商店描框设置：顶部状态所在位置和七条常见提示对照。'),
  offset: figure('/assets/docs/offset/groups.webp', '分开调整左框和商店框：电脑完成锁定、安卓锁定商店，以及两端的撤销位置。'),
  border: figure('/assets/docs/offset/window-border.webp', 'Windows：对比连标题栏一起圈住的系统黄边和只框商品格的商店描框，再从顶栏退出软件验证。'),
  ban: figure('/assets/docs/guide/ban-round.webp', '电脑完整版：识别当前画面、核对禁选冲突，在本回合跟打中查看建议。'),
  pair: figure('/assets/docs/companion/pair.webp', '电脑副屏：选择同 Wi-Fi / USB 直连，开启无线网页副屏，扫码后核对已连设备数。'),
  keep: figure('/assets/docs/report/keep-before-install.webp', '安卓手动记牌战报：选中有记录的场次，保存长图到相册或导出文档。'),
  lite: figure('/assets/docs/lite/live.webp', 'Lite 战报仪：电脑总览和牌库、安卓席位血量与实况、出怪、战报三个入口。'),
};

const windows: GuideStep[] = [
  {
    title: '先开终端，再开游戏',
    action: '把 Win64 完整版的 .exe 放到可写的固定文件夹。确认来源和版本后，右键 PRTS 客户端，选「以管理员身份运行」。模拟器不用设为管理员，雷电也不用开 ADB 调试。启动游戏，先只留本次要玩的窗口。',
    expected: '主窗口有「01 战术跟打」和「03 实时战报」。还在大厅时显示「待开局」是正常的。',
    issue: 'Windows 拦住了程序，能继续吗？', target: '/docs/choose#security',
  },
  {
    title: '检查实时采集',
    action: '点「03 实时战报」。Npcap 是帮助电脑接收对局数据的驱动。若提示缺少驱动，点「一键安装 Npcap 1.80」，装完点「重新检测」。已装好就跳过。',
    expected: '不再提示「未检测到 Npcap 驱动」。此时还不用选阵容。',
    issue: '提示「需管理员」或驱动装不上', target: '/docs/no-report#windows', images: figures.driver,
  },
  {
    title: '开一局卫戍协议',
    action: '在「01 战术跟打」对照游戏核对禁选，也就是这局受限的盟约和干员。选一套能用的阵容，到备战时打开「03 实时战报」，切到标有「当前」的场次。',
    expected: '例如游戏在第 5 回合，顶栏显示「记录中 · R05」。席位和血量与游戏相符，下一回合数字也会变。',
    issue: '攻略能看，战报却一直在等', target: '/docs/no-report#windows', images: figures.pc,
  },
];

const android: GuideStep[] = [
  {
    title: '在首页看权限，核对游戏版本',
    action: '安装安卓完整版 APK。若同时装有多个服，点「当前一键启动服」，按这次要玩的版本选官服或 B 服。看首页的悬浮窗提示，点「查看全部权限」可展开明细。',
    expected: '能看到抓包和悬浮助手两个入口。只装了一个服时，没有切换按钮也正常。',
    issue: '安装冲突，旧战报还没留存', target: '/docs/update#android',
  },
  {
    title: '进局前点「① 开启本机实时抓包」',
    action: '核实系统请求来自本应用，再允许本地 VPN。它用来在手机上读取本局数据，不是游戏加速器。若已有加速器占用 VPN，先在局外决定用哪一个。',
    expected: '按钮变成「① 本机实时抓包运行中 · 点击停止」。这时不要再点一次。',
    issue: '出现加速器提示，或没有变成运行中', target: '/docs/permissions#vpn', images: figures.android,
  },
  {
    title: '点「② 开启悬浮助手 · 进入游戏」',
    action: '如果跳到系统设置，允许本应用显示在其他应用上层，返回后再点一次。进入卫戍协议，横屏对局中点「阵容 ▾」展开抽屉，核对禁选再选阵。',
    expected: '游戏上方有悬浮入口。备战时，战报中的回合和席位能对上游戏。只看战报和常态描框不用一直录屏。',
    issue: '没有悬浮入口，或只有攻略没有回合', target: '/docs/no-frame#mobile',
  },
];

const lite: GuideStep[] = [
  {
    title: '打开对应设备的 Lite',
    action: '电脑运行文件名含 Lite 的 Win64 .exe；安卓安装文件名含 Lite 的 APK。Lite 可以自己选牌，不需要先导入阵容。',
    expected: '电脑直接进入战报仪，安卓首页第二个入口写着「开启悬浮战报仪 · 进入游戏」。',
    issue: '需要逐回合的阵容建议', target: '/docs/choose#compare',
  },
  {
    title: '先让战报动起来',
    action: '电脑核实来源后允许管理员权限，提示缺少采集驱动时安装 Npcap 1.80 并重新检测。安卓依次开启本机实时抓包和悬浮战报仪，确认本地 VPN 和悬浮窗权限。',
    expected: '备战时电脑「总览」或安卓「实况」能看到本局席位和血量，回合跟着游戏变。',
    issue: '界面能打开，数据一直为空', target: '/docs/no-frame#capture', images: figures.lite,
  },
  {
    title: '给一张想买的牌加框',
    action: '回到自己的备战商店，开启商店描框，从目标库选一张眼前未禁、未精锐的普通干员。电脑游戏使用窗口化或无边框窗口化。',
    expected: '货架上对应的商品亮框。买走后，这一格的框消失。',
    issue: '这张牌就在货架上，为什么不亮？', target: '/docs/no-frame#check',
  },
];

const web: GuideStep[] = [
  {
    title: '在玩游戏的设备上开副屏',
    action: '电脑点「副屏」→「同 Wi-Fi / USB 直连」→「开启无线网页副屏」。安卓从首页进「无线网页副屏」，在「无线网页副屏主机」点「开启主机」。',
    expected: '主机显示自己的连接地址或二维码。普通网页广场不会直接读取这局游戏。',
    issue: '没有连接地址或二维码', target: '/docs/companion#network', images: figures.pair,
  },
  {
    title: '另一台设备扫码',
    action: '用自己的手机或平板扫主机上的码，在浏览器里打开。也可以手动输入主机显示的完整链接。不要把链接、二维码或配对码发给别人。',
    expected: '浏览器出现副屏页面，主机上的已连设备数增加。副屏设备不用安装 APK。',
    issue: '扫码后浏览器打不开', target: '/docs/companion#network',
  },
  {
    title: '对照两边是不是同一局',
    action: '等到备战，在主机战报里选当前场次，再对照副屏上的回合和血量。',
    expected: '两边显示相同回合，进入下一回合后都会刷新。',
    issue: '主机战报也在等待', target: '/docs/no-report',
  },
];

const platforms: PlatformGuide[] = [
  { key: 'windows', label: 'Windows 完整版', checks: ['Windows 10 / 11，64 位', '已核对 Win64 完整版来源', '游戏已切到窗口化或无边框窗口化'], steps: windows },
  { key: 'android', label: '安卓完整版', checks: ['Android 8.0 或以上', '已核对 APK 来源', '没有加速器占用本地 VPN'], steps: android },
  { key: 'lite', label: 'Lite', checks: ['下载的是对应系统的 Lite', '只想看战报或自己选牌', '已在游戏设备上打开战报仪'], steps: lite },
  { key: 'web', label: '网页副屏', checks: ['玩游戏的主机已开启实时采集', '两台设备在能互访的网络', '副屏可以使用浏览器'], steps: web },
];

export const start: Article[] = [
  {
    slug: 'choose', title: '第一次用 PRTS，选哪个版本？怎么开第一局？', short: '新手上路', scope: '全平台',
    intro: '想按阵容一步步打，选完整版；只想看战报、自己追牌，选 Lite。只查攻略和图鉴，打开网页就行。',
    aliases: ['版本对比', '区别', '下哪个', '安装包', '苹果', 'iOS', 'iPad', '新手入门', '第一次来', '新手上路', '第一次开局', '快速开始', '怎么下载'],
    sections: [
      {
        id: 'safe', title: '它能帮我做什么？会封号吗？',
        text: 'PRTS 是《明日方舟》卫戍协议的第三方辅助工具。开局核对禁选，备战时给想买的商品加上高亮边框（描框），打完按回合看战报。买牌、上阵和调整站位都由你自己操作。',
        note: '对局数据在本机只读采集，按需在本机识图。不读写游戏内存、不修改游戏文件、不自动操作。第三方工具不能承诺免封，请以游戏方规则为准。',
        links: [['哪些信息会离开设备？', '/docs/privacy'], ['直接查阵容', '/plaza']],
      },
      {
        id: 'compare', title: '10 秒选版：我在哪里玩？',
        entries: [
          ['电脑玩，想跟打', 'Windows 完整版。支持 PC 客户端、MuMu 和雷电模拟器，还能自己编排阵容。'],
          ['安卓玩，想跟打', '安卓完整版。在悬浮抽屉看攻略、导入分享码。编排阵容请用电脑。'],
          ['只看战报、自己选牌', 'Windows 或安卓 Lite。保留实时战况、出怪预告和商店描框，不含阵容攻略。'],
          ['用手机或 iPad 当副屏', '在电脑或安卓主机采集本局，再用另一台设备的浏览器扫码看。'],
          ['只查资料', '直接用网页广场。电脑浏览器还能在线配阵。'],
        ],
        links: [['网页广场能做什么？', '/docs/web'], ['怎样连无线副屏？', '/docs/companion']],
      },
      {
        id: 'download', title: '从哪里下载？文件名看哪几个字？', download: true,
        text: 'Windows 10 / 11 的 64 位电脑选 Win64 .exe，Android 8.0 及以上选 Android .apk。Full 是完整版，Lite 是纯净版。GitHub 上的 Source code 是源码，不是安装包。',
        note: 'Mirror酱高速下载需要可用的 CDK。也可以从夸克网盘、GitHub Releases 或 QQ 群文件下载，不必为其他渠道加群。',
        links: [['找群号或整包更新入口', '/docs/update#package'], ['安卓换包前留存战报', '/docs/update#android']],
      },
      { id: 'first', title: '3 分钟开第一局', platforms },
      {
        id: 'security', title: 'SmartScreen 或杀毒软件拦住了，能直接放行吗？',
        warning: '先不要运行。SmartScreen 的信誉提醒和杀毒软件报出具体威胁是两回事。不能只凭文件名认定是误报。',
        entries: [
          ['提示「Windows 已保护你的电脑」', '查看提示来自哪个程序，核对下载渠道、文件名和版本。发布方提供 SHA-256 时，比较同一文件的校验值。来源无法确认就停下。'],
          ['发现具体威胁或已隔离', '保留隔离，不要恢复运行。记下安全软件、威胁名称和包版本，向项目方或安全软件厂商核实。即使校验值相同，也不能直接排除风险。'],
          ['校验不一致', '不要运行该文件。回到项目公布的渠道确认包名和版本，仍不一致就反馈。不要关闭防护，也不要把整目录加入白名单。'],
        ],
        links: [['私密反馈拦截提示', '/board?private=1'], ['暂时用网页查攻略', '/plaza']],
      },
    ],
    related: ['windows', 'android', 'lite', 'web'],
  },
  {
    slug: 'windows', start: 'windows', title: '电脑第一次打开，怎么知道接上了游戏？', short: 'Windows 完整版', scope: 'Windows · 完整版',
    intro: '看「03 实时战报」的当前场次。能翻攻略或看到「待开局」，都不代表已经收到这局的数据。',
    aliases: ['电脑', 'PC', '模拟器', '官服', 'win64', 'exe', '首次运行', '无边框窗口化'],
    sections: [
      { id: 'install', title: '启动前要装什么？', text: '明日方舟 PC 端请先切到窗口化或无边框窗口化，独占全屏可能看不到悬浮信息。', guideSteps: [windows[0], windows[1]], links: [['缺驱动时的安装按钮', '/docs/no-report#windows']] },
      { id: 'first', title: '进局后回合对得上吗？', guideSteps: [windows[2]], links: [['模拟器一直连接中', '/docs/no-report#emulator'], ['禁选没有同步', '/docs/guide#ban'], ['只开队友标记或商店框', '/docs/overlay#switches']] },
      {
        id: 'live', title: '不来回切窗口，怎么看建议？',
        guideSteps: [{
          title: '把跟打放到游戏上方', action: '主窗点「悬浮窗」。选阵后，在折叠顶栏点「阵容/详情 ▾」，打开「本回合跟打」。用模拟器时也可以试侧边抽屉。',
          expected: '游戏上方有悬浮条。展开后能看到回合和参考本数。', issue: '窗口不见了或点不动', target: '/docs/overlay#pc',
        }], links: [['改用手机当副屏', '/docs/companion#pc']],
      },
      {
        id: 'exit', title: '点了右上角 ×，怎么还在运行？',
        text: '点 × 时选了「最小化到任务栏」，主窗口会收起来。若还勾选了「记住我的选择」，下次就不再询问。采集、热更新检查和已开启的自动识图仍可能在后台运行，游戏窗口的黄边也可能还在。',
        entries: [
          ['这次彻底退出', '从任务栏恢复主窗口，打开顶栏「菜单」（登录后可能显示昵称），点「退出软件」。如果点 × 后弹出询问，也可选「直接退出软件」。'],
          ['只在 Lite 有托盘图标', '在 Windows 任务栏右侧展开隐藏图标，右键点 Lite 图标，选「退出」。完整版不用找托盘图标，也不用在任务管理器里强行结束。'],
          ['下次点 × 就退出', '顶栏菜单 →「版本与热更新」→「点击右上角关闭按钮时」，选「直接退出」。也可改回「每次询问」或「最小化」。'],
        ],
        images: figures.exit, links: [['退出后再看游戏窗口黄边', '/docs/offset#border']],
      },
    ], related: ['guide', 'shop', 'no-report'],
  },
  {
    slug: 'android', start: 'android', title: '安卓先开抓包还是先开悬浮助手？', short: '安卓完整版', scope: 'Android · 完整版',
    intro: '要自动同步这局，先开抓包，再开悬浮助手。只想在应用里查攻略，可以都不开。',
    aliases: ['Android', 'apk', '手机', '首次启动', '悬浮球', '安装权限', '官服切换', 'B服'],
    sections: [
      { id: 'check', title: '官服和 B 服怎么选？', guideSteps: [android[0]], links: [['首页提示没找到游戏', '/docs/permissions#game']] },
      { id: 'start', title: '首页两个按钮分别做什么？', guideSteps: [android[1], android[2]] },
      { id: 'ball', title: '悬浮助手挡住游戏，能缩小吗？', guideSteps: [{
        title: '收成悬浮球', action: '点顶栏的「收球」。想恢复时单击悬浮球，再点右侧的阵容按钮。',
        expected: '先恢复顶栏，再展开抽屉。收球本身不会停止本机抓包。', issue: '收球后还想留着左框或商店框', target: '/docs/overlay#ball',
      }] },
    ], related: ['permissions', 'overlay', 'guide'],
  },
  {
    slug: 'lite', start: 'lite', title: '只看战报和追牌，Lite 怎么用？', short: 'Lite 战报仪', scope: 'Windows / Android · Lite',
    intro: 'Lite 不用选阵。进局核对回合和血量，再按需打开出怪预告或商店描框。',
    aliases: ['轻量版', '战报仪', '安卓Lite', '电脑Lite', '简洁版', '战报版'],
    sections: [
      { id: 'windows', title: '电脑上怎么查牌库、导出战报？', guideSteps: [{
        title: '打开战报仪', action: '运行 Win64 Lite，核实来源后允许管理员权限。按提示安装采集驱动 Npcap。进局看「总览」，点「牌库」查余量，战后选中记录点「导出」。',
        expected: '局内显示正在记录的回合。已有实战记录的场次可选择 HTML 或 PNG。', issue: '一直显示待开局', target: '/docs/no-report#windows', images: figures.lite,
      }] },
      { id: 'android', title: '安卓上怎么切出怪和战报？', guideSteps: [{
        title: '先开抓包，再进游戏', action: '首页开启本机实时抓包，允许本地 VPN，再点「开启悬浮战报仪 · 进入游戏」。允许悬浮窗，局内点顶栏右侧的战报按钮。',
        expected: '抽屉底部有「实况」「出怪」「战报」。实况看血量，出怪看波次，战报查已记录的回合。', issue: '抽屉里没数据', target: '/docs/no-report#android',
      }] },
      { id: 'scope', title: '为什么没有攻略和阵容工坊？', text: 'Lite 不含战术跟打、阵容工坊和桌面盟约识图。想导入阵容请用完整版。两个产品的本地记录分开保存。', guideSteps: [lite[2]], links: [['追踪和追金的区别', '/docs/shop#rules']] },
    ], related: ['report', 'shop', 'companion'],
  },
  {
    slug: 'web', start: 'web', title: '手机和电脑浏览器能做什么？', short: '网页广场与副屏', scope: '手机 / 电脑浏览器',
    intro: '网页广场可以直接查阵容、图鉴和周报。要看正在打的这一局，先在玩游戏的设备上开副屏。',
    aliases: ['网站', '免下载', '资料库', '赛季', '没有配阵', '网页副屏'],
    sections: [
      { id: 'browse', title: '怎么查阵容和干员？', guideSteps: [{
        title: '先核对序列', action: '进入阵容广场，按禁选、盟约或干员筛选，点开一套阵容。要看过去的方案，单独切换到历史序列 0。',
        expected: '能看到该序列下的阵容、站位和打法。技能、装备与转职材料可以再去图鉴查。', issue: '搜不到想要的阵容', target: '/docs/guide#choose',
      }], links: [['阵容广场', '/plaza'], ['卫戍图鉴', '/wiki'], ['扫码看本局战报', '/docs/companion']] },
      { id: 'edit', title: '手机上找不到在线配阵？', text: '在线配阵要用电脑浏览器。选战场、摆好站位并填写阶段安排后，把完整分享码导入完整版，就能在手机上跟打。', links: [['电脑在线配阵', '/workshop'], ['保留原阵容，另存一份', '/docs/workshop#copy'], ['导入分享码', '/docs/workshop#share']] },
      { id: 'meta', title: '周报里的胜率能直接照搬吗？', text: '先选同一序列、模式和难度，再一起看胜率与样本量。样本少时，一两局就可能拉开差距。遇到数据疑问时，记下筛选条件再到留言板反馈。', links: [['环境周报', '/meta'], ['留言板', '/board']] },
    ], related: ['workshop', 'guide', 'support'],
  },
];
