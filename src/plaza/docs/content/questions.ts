import type { Article } from './schema';
import { figures } from './start';

export const questions: Article = {
  slug: 'trouble', title: '07 常见问答：第一次用，卡在哪一步？', short: '07 常见问答', scope: '全平台',
  intro: '进局后战报不动，先看当前场次。回合在动却没有框，再查目标和遮挡；只有已经画出但偏了的框才需要校准。',
  aliases: ['FAQ', '问答', '故障', '求助', '排障', '出错', '不能用', '常见问题 Q&A'],
  sections: [
    {
      id: 'game', title: '对局与战报',
      questions: [
        {
          id: 'no-report', title: '已经开打了，怎么一条战报都没有？', scope: '四端客户端', featured: true,
          aliases: ['没战报', '无战报', '没有战报', '战报不动', '一直等待', '战报没数据', '进局没反应'],
          answer: '先切到当前场次，等到备战对照回合和血量。电脑看采集提示，安卓查首页本机实时抓包是否在运行。只看得到攻略或旧战报，不代表接上了这局。',
          target: '/docs/no-report', images: figures.pc,
        },
        {
          id: 'round-one', title: '攻略已经显示 R1，为什么战报还在等？', scope: 'Windows / Android · 完整版',
          aliases: ['R1', '首回合', '卡在第一回合', '攻略不跳回合'],
          answer: 'R1 攻略可以提前看。进局后先对照当前战报的回合和席位。战报在动、攻略没动，就检查自己是不是手动翻到了别的回合。',
          target: '/docs/guide#round',
        },
        {
          id: 'emulator-admin', title: '雷电模拟器要开 ADB 吗？管理员权限给谁？', scope: 'Windows · 完整版 / Lite',
          aliases: ['雷电', 'ADB', '雷电调试', '模拟器管理员', '谁要以管理员身份运行'],
          answer: '雷电不用开 ADB 调试。确认程序来源后，右键 PRTS 客户端，选「以管理员身份运行」。不用把模拟器设为管理员。',
          target: '/docs/windows#install',
        },
        {
          id: 'emulator-connecting', title: '雷电模拟器一直显示「连接中 · 驱动」，怎么办？', scope: 'Windows · 完整版 / Lite',
          aliases: ['雷电连不上', 'MuMu', '连接中', '驱动', '连接中·驱动', '桥接', 'NAT', '模拟器没战报', '采集诊断'],
          answer: '雷电和 MuMu 都先看网络用的是 NAT 还是桥接，桥接要选对网卡。进一局卫戍协议，等到备战还没数据，就在 PRTS 主窗口按 Ctrl+Shift+F9，核对「游戏客户端」「采集通道」，再看「游戏连接字节」的下行有没有增加。',
          target: '/docs/no-report#windows',
        },
        {
          id: 'npcap', title: '没装 Npcap 也有结算，还用装吗？提示占用怎么办？', scope: 'Windows · 完整版 / Lite',
          aliases: ['未装 Npcap', 'Npcap 装不上', '驱动下载失败', '浏览器下 1.80', 'Npcap占用', '旧版Npcap', '卸载Npcap', 'npcap.sys', '一键安装Npcap失败', '驱动装不上', 'DLL被占用'],
          answer: '基础结算可能记得到，但禁选或首领伤害可能不全。提示驱动或 DLL 被占用，先从菜单退出 PRTS，关游戏、加速器和抓包工具。仍被占用就重启后先装官方 Npcap 1.80。旧版冲突时从 Windows 应用设置卸载旧版再重启安装，别手删系统文件。',
          target: '/docs/no-report#windows',
        },
        {
          id: 'pc-proxy', title: '电脑开了网易 UU 或 Clash，为什么战报不动？', scope: 'Windows · 完整版 / Lite',
          aliases: ['UU', '网易UU', 'Clash', 'Clash TUN', '回环', 'Loopback', '电脑加速器', '代理抓不到'],
          answer: '本地转发可能只走回环。先确认 Npcap 和 Loopback 支持可用，以管理员身份运行 PRTS。只留本局窗口，别来回切节点。旧版先更新到最新正式版，仍无数据时等离局再关代理或加速器对比。',
          target: '/docs/no-report#windows',
        },
        {
          id: 'missing-round', title: '中途才开，前几回合能补回来吗？', scope: '四端客户端',
          aliases: ['战报缺失', '缺回合', '中途启动', '少了几轮', '未记录是零吗'],
          answer: '不一定。先分清「未记录」和数字 0，漏记的回合不能算零漏怪。下局进房前就开采集。',
          target: '/docs/no-report#partial',
        },
        {
          id: 'deck', title: '牌库剩余数量是空的，已经抽完了吗？', scope: '战报与副屏',
          aliases: ['当局牌库', '牌库空白', '牌库没数字'],
          answer: '空白不能当成抽完。先核对场次和回合，容量或持有量不全时算不出余量。只有明确显示 0 才表示剩余零张。',
          target: '/docs/report#stats',
        },
        {
          id: 'export', title: '留了长图，重装后能导回去吗？', scope: '四端客户端',
          aliases: ['战报恢复', '导出恢复', '记录丢失', '战报能导入吗'],
          answer: '不能靠长图或 HTML 恢复全部记录和设置。先在应用外打开文件确认能读。需要保留应用内历史时，暂时不要卸载。',
          target: '/docs/report#save',
        },
        {
          id: 'manual-export', title: '安卓有实时战报，怎么找不到保存长图？', scope: 'Android · 完整版 / Lite',
          aliases: ['没有导出按钮', '手动记牌不见了', '安卓导出战报', '找不到保存长图'],
          answer: '先在「单局战报」下展开「手动记牌战报（旧版备用）」。有手动记录才显示保存和导出按钮，不能用它们导出全部实时战报。没有导出入口的场次请另行截图留存。',
          target: '/docs/report#save',
        },
      ],
    },
    {
      id: 'display', title: '商店与悬浮窗',
      questions: [
        {
          id: 'shop', title: '商店里明明有想买的牌，为什么没框？', scope: '四端客户端', featured: true,
          aliases: ['没框', '不亮框', '商店没框', '商店不亮框', '没有描框', '商店不亮', '商店没黄框'],
          answer: '先看本局回合有没有更新。回到自己的备战商店，打开描框，选货架上一张未禁、未精锐的普通牌，收起挡住货架的窗口。完全没框时不用先调位置。',
          target: '/docs/no-frame#check', images: figures.shop,
        },
        {
          id: 'offset', title: '左框很准，只有商店框歪了，得全重调吗？', scope: '四端客户端', featured: true,
          aliases: ['框偏了', '框错位', '对不齐', '只调左框', '只调商店框'],
          answer: '不用。保持平时的窗口大小或横屏方向，在「校准框位」里只选偏的那组。核对人数或槽数，调到首尾都对齐再锁定。',
          target: '/docs/offset',
        },
        {
          id: 'wide', title: '带鱼屏两边有黑边，框位按屏幕还是按游戏调？', scope: 'Windows · 完整版 / Lite',
          aliases: ['34寸', '带鱼屏', '超宽屏', '21:9', '两侧黑边'],
          answer: '按平时玩的游戏窗口调。黑边不用算进去，画面贴边也以实际头像和商品格为准。「左框」对齐上下两个头像，「商店框」对齐首尾两格，分别点「完成锁定」。',
          target: '/docs/offset#windows',
        },
        {
          id: 'multi', title: '多开模拟器，框跑到另一个窗口了怎么办？', scope: 'Windows · 完整版 / Lite',
          aliases: ['B服PC', '多开抓错', '抓错窗口', '多开模拟器'],
          answer: '先别校准。玩 B 服 PC 端或模拟器时，关掉其他游戏实例，包括后台脚本挂着的窗口。只留当前游戏，核对战报席位、血量和回合，再展开自己的商店看框。',
          target: '/docs/no-frame#device',
        },
        {
          id: 'unselected', title: '这张牌没手选，怎么也亮了？', scope: '四端客户端',
          aliases: ['乱亮框', '没选也亮', '自动追金', '自己亮了'],
          answer: '自动追踪和手选可以一起生效。先查「盯场上未精锐」和「差1追金」，完整版再核对当前跟打方案。',
          target: '/docs/shop#rules',
        },
        {
          id: 'ball', title: '收球后能只留商店框吗？', scope: 'Android · 完整版 / Lite',
          aliases: ['收球后没框', '收球后不显示', '收球后保留', '收球留左框'],
          answer: '可以。在「收球后保留」里开商店框、关左框，商店描框总开关也要开。想只留左框就反过来。关店或战斗中，商店框仍会暂停。',
          target: '/docs/overlay#ball',
        },
        {
          id: 'left-bar', title: '回合或联防结束后，左栏怎么没回来？', scope: 'Android · 完整版 / Lite',
          aliases: ['收球没左栏', '回合结束左栏消失', '联防结束', '左栏消失', '左栏不见了', '过场消失'],
          answer: '开了无障碍智能避让时，等 1 至 3 秒过场暗幕结束，轻点游戏空白处、备战时动一下棋子，或点悬浮球展开顶栏即可，不用重启抓包。若每次收球都消失，单独打开「收球后保留」里的「左框」。',
          target: '/docs/overlay#avoid',
        },
        {
          id: 'border', title: '为什么《明日方舟》窗口周围有时会亮一圈黄框？', scope: 'Windows · 完整版 / Lite',
          aliases: ['黄边', '窗口发黄', '一圈黄框', '有黄框', '周围有黄框', '明日方舟黄框', '游戏窗口黄框', '黄框', '一圈黄边', '窗口捕获', '为什么有黄框', '明日方舟窗口周围有时候有黄框'],
          answer: '连标题栏都圈住，通常是 Windows 的窗口捕获提示；只圈商品格才是商店描框。完整版自动查禁选时也会短暂取画面。保持游戏开着，从顶栏菜单点「退出软件」，等几秒看黄边是否消失。若还在，检查 OBS、录屏或窗口共享。调框、锁框和重装游戏都关不掉系统提示。',
          target: '/docs/offset#border', images: figures.border,
        },
        {
          id: 'exit', title: '点右上角 × 关不掉，怎么彻底退出？', scope: 'Windows · 完整版 / Lite',
          aliases: ['关不掉', '叉不掉', '托盘', '最小化到托盘', '系统托盘', '任务管理器', '退出软件', '关闭按钮', '最小化到任务栏'],
          answer: '点 × 可能只是最小化到任务栏，后台采集和识图仍可能运行。恢复主窗口，打开顶栏菜单点「退出软件」。只有 Lite 还可右键托盘图标选「退出」。想改默认行为，在「版本与热更新」里把「点击右上角关闭按钮时」改为「直接退出」。',
          target: '/docs/windows#exit', images: figures.exit,
        },
        {
          id: 'ribbon', title: '顶栏金框旁的数字和 +N 是什么？怎么展开？', scope: 'Windows / Android · 完整版',
          aliases: ['顶栏盟约', '盟约显示不全', '+N', '金框刚需', '盟约人数', '点按简卡', '悬停简卡', '安卓竖屏只有一个盟约', '阵容下拉'],
          answer: '金框是刚需，盟约前的数字是建议人数，+N 表示还有 N 枚推荐。选阵后，电脑最多显示三枚，悬停头像或盟约看简卡。安卓点头像或盟约展开，横屏按宽度显示，竖屏优先留头像和一枚主刚需。点「收起」关简卡，横屏局内点「阵容 ▾」开抽屉。Lite 没有这张卡。',
          target: '/docs/overlay', images: [...figures.pcBar, ...figures.phoneBar],
        },
      ],
    },
    {
      id: 'other', title: '安全、安装与连接',
      questions: [
        {
          id: 'safe', title: '会自动买牌吗？能保证不封号吗？', scope: '四端客户端',
          aliases: ['封号', '会封吗', '免封', '自动买牌', '改不改内存'],
          answer: '不会替你买牌，也不能承诺免封。它只读本机对局数据、按需在本机识图，不读写游戏内存、不改游戏文件、不自动操作。使用前先核对游戏方规则。',
          target: '/docs/choose#safe',
        },
        {
          id: 'security', title: 'Windows 拦截了下载，都是误报吗？', scope: 'Windows · 完整版 / Lite',
          aliases: ['SmartScreen', '杀软报毒', '被隔离', 'Windows 已保护你的电脑', '病毒警告'],
          answer: '不能一概当成误报。先看是 SmartScreen 信誉提醒还是明确的威胁告警。前者核对来源、版本和公开校验值；后者保留隔离并反馈。不要关闭防护或给整个目录加白。',
          target: '/docs/choose#security',
        },
        {
          id: 'upgrade', title: '安卓提示安装冲突，要先卸载吗？', scope: 'Android · 完整版 / Lite', featured: true,
          aliases: ['安装冲突', '安卓安装冲突', '签名不一致', '换签', '无法覆盖安装'],
          answer: '先别卸载。核对 APK 来源、版本和产品，先留好重要战报，在应用外打开核对。只有发布说明确认需要换签重装、你也接受未留存数据会丢失时，再换包。',
          target: '/docs/update#android',
        },
        {
          id: 'vpn', title: '安卓提示 VPN 冲突，加速器要关吗？', scope: 'Android · 完整版 / Lite', featured: true,
          aliases: ['VPN冲突', '加速器冲突', '强行接管', '抓包和加速器'],
          answer: '占用同一条 VPN 通道时要二选一。对局中先不要切换。想用本机实时抓包，离局后再断开占用通道的应用，回首页重新开启抓包。',
          target: '/docs/permissions#vpn',
        },
        {
          id: 'game-space', title: '游戏手机没开加速器，为什么显示运行中却是 0 数据？', scope: 'Android · 完整版 / Lite',
          aliases: ['红魔', '游戏空间', '双网加速', '双WLAN', 'IPv6', '5G没数据', '划掉后台', '运行中但没数据'],
          answer: '游戏空间的双网、双 WLAN 或内置加速也可能绕过本地 VPN。离局后关掉这些选项，改用普通 Wi-Fi 单独试一局。切进游戏别划掉 PRTS 后台卡片，能锁就锁住。',
          target: '/docs/permissions#game-space', images: figures.gameSpace,
        },
        {
          id: 'scan', title: '手机扫盟约不弹授权，或者颜色不对、识别不全？', scope: 'Android · 完整版',
          aliases: ['后台弹出', '后台弹出界面', '色彩增强', '狩猎模式', '识别盟约没反应'],
          answer: '先检查系统是否允许 PRTS 在后台弹出界面，关闭游戏空间的狩猎模式、色彩增强。进横屏游戏打开盟约总览，再点「识别盟约」并允许本次共享。没读全就手动核对，日常战报不用一直录屏。',
          target: '/docs/permissions#game-space',
        },
        {
          id: 'record', title: '看战报和亮框，必须一直录屏吗？', scope: 'Android · 完整版 / Lite',
          aliases: ['一直录屏', '持续录屏', '录屏权限', '不想开无障碍'],
          answer: '不用。先确认本机抓包在运行，要在游戏上方看信息再开悬浮窗。临时识图和智能避让是另外两项授权。',
          target: '/docs/permissions#optional',
        },
        {
          id: 'client', title: '游戏装好了，为什么没找到客户端或切服按钮？', scope: 'Android · 完整版 / Lite',
          aliases: ['未检测到《明日方舟》客户端', '找不到游戏', '不能切服', '没有官服切换', '渠道服', '应用分身', '双开'],
          answer: '只认出一个服时没有切换按钮。官服和 B 服都在识别名单里。若一个也没找到，先查「读取已安装应用列表」。包名不同的渠道服或被系统隔离的分身可能认不出，先用原版客户端试。',
          target: '/docs/permissions#game',
        },
        {
          id: 'network', title: '扫码后打不开副屏，怎么办？', scope: 'Windows / Android 作主机', featured: true,
          aliases: ['副屏连不上', '扫码打不开', '副屏打不开', '副屏没数据'],
          answer: '先用浏览器打开主机当前显示的完整链接。同 Wi-Fi 直连时，确认两台设备可以互访。配对码变了要重新扫。网页能开但不更新，先看主机有没有本局回合。',
          target: '/docs/companion#network',
        },
        {
          id: 'private', title: '反馈截图能只给站长看吗？', scope: '网页广场',
          aliases: ['私密工单', '截图隐私', '仅站长可见'],
          answer: '可以。先遮住昵称、账号、邮箱、二维码和连接地址。登录留言板，确认「仅站长可见」再投递私密工单。不要发送密码、验证码或原始网络数据。',
          target: '/docs/support#where',
        },
      ],
    },
    {
      id: 'plans', title: '选版、配阵与工具',
      questions: [
        {
          id: 'lite', title: 'Lite 里怎么没有阵容攻略？', scope: 'Windows / Android · Lite',
          aliases: ['Lite跟打', 'Lite没有攻略', '纯净版可以导入吗'],
          answer: 'Lite 保留实时战况、战报和自己选牌，不含战术跟打。想导入阵容逐回合看建议，先核对下载的文件名，换用同平台完整版。',
          target: '/docs/lite#scope',
        },
        {
          id: 'ban-progress', title: '禁选识别停在 20/26（77%），是抓包卡住了吗？', scope: 'Windows · 完整版',
          aliases: ['20/26', '77%', '没扫全', '补扫', '盟约没读全', '卡抓包', '禁选进度'],
          answer: '画面识别（OCR）已读到 26 项盟约中的 20 项，不代表抓包卡住或漏了对局数据。一屏放不下，就在游戏禁选页往下滚一点补扫，也可以点「手动核对 / 修改盟约」补齐受限项。用抽屉就点「展开核对」。',
          target: '/docs/guide#ban',
        },
        {
          id: 'ban', title: '禁选没识别出来，还能跟打吗？', scope: 'Windows / Android · 完整版',
          aliases: ['禁选没同步', 'Ban没识别', 'OCR失败', '漏了禁选', '手动补禁选'],
          answer: '可以。先停在游戏的「1/3 确认信息」或盟约总览，对着受限标记手动核对。电脑也能识别当前画面或粘贴截图，安卓不想共享画面就手动选。',
          target: '/docs/guide#ban',
        },
        {
          id: 'mobile-web', title: '手机网页上怎么找不到在线配阵？', scope: '网页广场',
          aliases: ['手机配阵', '没有在线配阵'],
          answer: '在线配阵要用电脑浏览器。手机可以查图鉴和阵容；想在手机上跟打，把编好的分享码导入安卓完整版。',
          target: '/docs/web#edit',
        },
        {
          id: 'calc', title: '叠层和阿戈尔计算器在哪里？怎么选人和撤人？', scope: 'Windows · 完整版',
          aliases: ['计算器', '叠层计算器', '阿戈尔计算器', '整备区', '自动离场', '精锐切换', '点空地选人'],
          answer: '电脑完整版进「05 趣味工具」→「叠层 · 阿戈尔计算器」。点空格选人，把未锁定的干员拖到下方干员池可自动离场。拖到整备区会保留干员，镜匠在这里要切到「精锐」才加层。安卓、Lite 和网页没有这两个计算器。',
          target: '/docs/tools#calculators',
        },
        {
          id: 'radio', title: '战术电台怎么换自定义音乐，导入朋友的歌单？', scope: 'Windows · 完整版',
          aliases: ['导入导出', '导入歌单', '导出歌单', '随机轮换', '播完即停', '自定义音乐', '导入ZIP', '导出ZIP'],
          answer: '在「05 趣味工具」打开战术电台，点阶段曲名选本地音乐和播放模式。换歌单前先「导出 ZIP」备份，再「导入 ZIP」并核对覆盖内容。事件音量单独在「02 关键事件提示音」里调。',
          target: '/docs/tools#radio',
        },
        {
          id: 'code', title: '朋友发的分享码，为什么粘贴了也没用？', scope: 'Windows / Android · 完整版',
          aliases: ['分享码导入失败', '口令导入', 'PRTSC1-', '短码打不开'],
          answer: '先看前缀。PRTS# 是需要联网的阵容短码，PRTS1- 是离线阵容长码，PRTSC1- 要去电脑计算器导入。入口对了，再检查有没有漏字或多复制标点。',
          target: '/docs/workshop#share',
        },
      ],
    },
  ],
  related: ['support', 'privacy'],
};
