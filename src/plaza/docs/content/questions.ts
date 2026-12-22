import type { Article } from './schema';

export const questions: Article = {
  slug: 'trouble', title: '常见问题 Q&A', scope: '全平台',
  intro: '按现象排查。进局后先核对本局回合，再看商店是否命中目标，最后检查框位。',
  aliases: ['FAQ', '问答', '故障', '求助', '排障', '出错', '不能用'],
  sections: [
    {
      id: 'game', title: '对局与战报',
      questions: [
        {
          id: 'no-report', title: '进局后战报一直没有数据？', scope: '四端客户端', featured: true,
          aliases: ['没战报', '无战报', '没有战报', '战报不动', '一直等待'],
          answer: '确认打开的是当前场次。电脑检查管理员权限和 Npcap；安卓检查本机实时抓包是否运行。等到备战，回合和血量跟着游戏变化才算接上。',
          target: '/docs/no-report',
        },
        {
          id: 'round-one', title: '攻略显示 R1，为什么战报还在等待？', scope: '完整版',
          aliases: ['R1', '首回合', '卡在第一回合'],
          answer: '第一回合的攻略可以提前查看。只有当前场次的回合和席位开始更新，才说明收到了这局的数据。',
          target: '/docs/no-report',
        },
        {
          id: 'missing-round', title: '中途才打开终端，前几回合能补齐吗？', scope: '四端客户端',
          aliases: ['战报缺失', '缺回合', '中途启动', '少了几轮'],
          answer: '不一定。中途启动或断线前的部分记录可能缺失。「未记录」不能当作零漏怪。下一局建议在开局前开启采集。',
          target: '/docs/no-report#partial',
        },
        {
          id: 'deck', title: '当局牌库没显示剩余数量，就是抽完了吗？', scope: '副屏与历史战报',
          aliases: ['当局牌库', '牌库空白', '牌库没数字'],
          answer: '先核对场次。无法确认容量或持有量时，剩余数量可能留空。只有明确显示为 0 才按零张理解。',
          target: '/docs/report#stats',
        },
        {
          id: 'export', title: '战报导出成图片，重装后能恢复记录吗？', scope: '四端客户端',
          aliases: ['战报恢复', '导出恢复', '记录丢失'],
          answer: '长图和 HTML 可以在应用外阅读，不能当作完整的数据备份。重要场次还没留存，或必须保留应用内记录时，先不要卸载。',
          target: '/docs/report#save',
        },
      ],
    },
    {
      id: 'display', title: '商店与悬浮窗',
      questions: [
        {
          id: 'shop', title: '商店里有想要的牌，为什么没框？', scope: '四端客户端', featured: true,
          aliases: ['没框', '不亮框', '商店没框', '商店不亮框', '没有描框'],
          answer: '先确认本局战报在更新。回到自己棋盘的备战阶段，展开商店，选货架上一张未禁选、未精锐的普通干员试一下。完全没框时先查目标和遮挡，不要先调位置。',
          target: '/docs/no-frame',
        },
        {
          id: 'offset', title: '左框或商店框偏了怎么调？', scope: '四端客户端', featured: true,
          aliases: ['框偏了', '框错位', '对不齐'],
          answer: '保持平时使用的窗口大小或横屏方向，只校准偏移的那一组。检查首尾两端都对齐后再确认，不用重置另一组。',
          target: '/docs/offset',
        },
        {
          id: 'unselected', title: '没手选这张牌，为什么也亮了？', scope: '四端客户端',
          aliases: ['乱亮框', '没选也亮', '自动追金'],
          answer: '检查「盯场上未精锐」和「差1追金」。自动追踪与手选可以同时生效，即使不在手选列表，符合追踪条件也会亮框。',
          target: '/docs/shop#rules',
        },
        {
          id: 'ball', title: '收球后只想保留商店框，可以吗？', scope: '安卓完整版与 Lite',
          aliases: ['收球后没框', '收球后不显示', '收球后保留'],
          answer: '在「收球后保留」里开启商店框、关闭左框，同时保持商店描框总开关开启。进入战斗或关店后，商店框仍会暂停。',
          target: '/docs/overlay#ball',
        },
        {
          id: 'border', title: '电脑游戏窗口整圈发黄，是框位错了吗？', scope: 'Windows',
          aliases: ['黄边', '窗口发黄', '一圈黄框'],
          answer: '如果黄边连标题栏都包住，可能是系统的窗口捕获提示。先核对当前是否在识图、显示辅助框或校准，不要为外圈黄边清空框位。',
          target: '/docs/offset#border',
        },
        {
          id: 'ribbon', title: '折叠顶栏只显示三个盟约，+N 是什么？', scope: 'Windows 完整版',
          aliases: ['顶栏盟约', '盟约显示不全', '+N'],
          answer: '折叠时最多展示三枚优先推荐的盟约，+N 是其余推荐数量。例如 +2 表示另有两枚，完整内容仍在所选阵容里。',
          target: '/docs/overlay#pc',
        },
      ],
    },
    {
      id: 'other', title: '安装、权限与连接',
      questions: [
        {
          id: 'upgrade', title: '安卓提示安装冲突，要先卸载吗？', scope: '安卓完整版与 Lite', featured: true,
          aliases: ['安装冲突', '安卓安装冲突', '签名不一致', '换签'],
          answer: '先不要卸载。核对安装包来源和产品，导出重要战报并在应用外确认能打开。只有确定签名不同、数据已妥善留存，才按发布说明换包。',
          target: '/docs/update#android',
        },
        {
          id: 'vpn', title: '安卓提示 VPN 冲突怎么办？', scope: '安卓完整版与 Lite', featured: true,
          aliases: ['VPN冲突', '加速器冲突'],
          answer: '本机实时抓包和占用同一 VPN 通道的加速器不能同时运行。等对局结束再决定保留哪一个，避免中途切换引起重连。',
          target: '/docs/permissions#vpn',
        },
        {
          id: 'record', title: '看战报和亮框必须一直录屏吗？', scope: '安卓完整版与 Lite',
          aliases: ['一直录屏', '持续录屏', '录屏权限'],
          answer: '不需要。实时战报使用本地 VPN，悬浮显示需要悬浮窗权限。临时识图和智能避让另有授权要求。',
          target: '/docs/permissions#optional',
        },
        {
          id: 'network', title: '副屏二维码扫了打不开怎么办？', scope: '电脑或安卓作主机', featured: true,
          aliases: ['副屏连不上', '扫码打不开', '副屏打不开'],
          answer: '用浏览器打开主机显示的链接，确认两台设备能互访。配对码变了就重新扫码。网页能打开却不更新时，先看主机本局有没有数据。',
          target: '/docs/companion#network',
        },
        {
          id: 'private', title: '反馈截图怎样避免公开？', scope: '网页广场',
          aliases: ['私密工单', '截图隐私', '仅站长可见'],
          answer: '先遮住昵称、邮箱、二维码与连接地址。登录留言板，发送前确认选择「仅站长可见」。不要附上密码、验证码或原始网络数据。',
          target: '/docs/support#where',
        },
      ],
    },
    {
      id: 'plans', title: '选版、配阵与工具',
      questions: [
        {
          id: 'lite', title: 'Lite 能跟着攻略打吗？', scope: '电脑与安卓',
          aliases: ['Lite跟打', 'Lite没有攻略'],
          answer: 'Lite 可以看战报和自由选牌，没有战术跟打和阵容工坊。想按攻略逐回合跟打，请用完整版。',
          target: '/docs/lite#scope',
        },
        {
          id: 'mobile-web', title: '手机网页怎么找不到在线配阵？', scope: '网页广场',
          aliases: ['手机配阵', '没有在线配阵'],
          answer: '在线配阵只在电脑浏览器开放。手机可以查阵容和图鉴；要在手机上跟打，可以把阵容分享码导入安卓完整版。',
          target: '/docs/web#edit',
        },
        {
          id: 'calc', title: '叠层和阿戈尔计算器在哪里？', scope: 'Windows 完整版',
          aliases: ['计算器', '叠层计算器', '阿戈尔计算器'],
          answer: '进入「05 趣味工具」里的「叠层 · 阿戈尔计算器」。安卓、Lite 和网页广场没有这个入口。',
          target: '/docs/tools#calculators',
        },
        {
          id: 'code', title: '收到分享码，为什么导入不了？', scope: '完整版',
          aliases: ['分享码导入失败', '口令导入', 'PRTSC1-'],
          answer: '先看前缀。PRTS# 是跟打阵容分享码；PRTSC1- 是电脑完整版的计算器口令。两者入口不同。再检查有没有缺字或多复制标点。',
          target: '/docs/tools#calculators',
        },
      ],
    },
  ],
  related: ['support', 'privacy'],
};
