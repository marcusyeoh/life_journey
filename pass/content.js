/**
 * Pickle Pass Asia bilingual content store (EN + ZH).
 * Locked to Al Ries 10-second positioning, MOTAC Act 482 split-checkout wording,
 * strict public privacy (no property name before checkout), and Hallmark Floor rules.
 */

export const SITE_CONFIG = {
  brand: 'Pickle Pass Asia',
  domain: 'picklepass.asia',
  klHomeSeries: 'Pickle Pass × Life Journey',
  scoreboardUrl: '/',
  /**
   * Leave empty until verified E.164 digits (no leading +) are supplied.
   * With empty string, https://wa.me/?text=... opens WhatsApp pre-filled so the sender selects the recipient.
   */
  whatsappNumber: '',
  defaultLang: 'en',
  supportedLangs: ['en', 'zh'],
  assets: {
    hero: './assets/hero-showdown.jpg',
    stay: './assets/klcc-skypool.jpg',
  },
};

export const CONTENT = {
  en: {
    meta: {
      title: 'Pickle Pass Asia',
      description: 'Asia’s Play & Stay Club. Weekly club showdowns across five Asian cities with member-rate KLCC stays.',
      skipToContent: 'Skip to content',
    },
    nav: {
      brand: 'Pickle Pass Asia',
      links: [
        { id: 'passport', label: 'Passport', href: '#passport' },
        { id: 'showdowns', label: 'Showdowns', href: '#showdowns' },
        { id: 'stay', label: 'Stay', href: '#stay' },
        { id: 'partner', label: 'Partner', href: '#partner' },
      ],
      langToggle: {
        enLabel: 'EN',
        zhLabel: '中文',
        ariaLabel: 'Switch language',
      },
      cta: 'Join a Showdown',
    },
    hero: {
      headline: 'Asia’s Play & Stay Club',
      subtitle: 'Win free play across five cities at weekly club showdowns.',
      primaryCta: 'Join a Showdown',
      secondaryCta: 'Partner Your Club',
      imageAlt: 'Asian pickleball player mid-backhand against a dark court backdrop',
    },
    passport: {
      id: 'passport',
      heading: 'How Winner’s Passport works',
      promises: [
        {
          number: '01',
          title: 'Weekly Club Showdowns',
          body: 'AI DUPR seeding for fair Gold, Silver, Bronze brackets.',
        },
        {
          number: '02',
          title: 'Win once. Play free in 5 Asian cities.',
          body: 'Winners earn free guest play across partner hubs.',
        },
        {
          number: '03',
          title: 'Partner clubs plus member-rate KLCC stays.',
          body: 'Booked directly with each venue and partner residence.',
        },
      ],
      hubsHeading: 'Five city hubs',
      hubs: [
        {
          code: 'KL',
          city: 'Kuala Lumpur',
          country: 'Malaysia',
          status: 'Home Hub',
          note: 'Life Journey weekly play',
          state: 'home',
        },
        {
          code: 'MDN',
          city: 'Medan',
          country: 'Indonesia',
          status: 'Next Launch',
          note: 'Opening soon',
          state: 'next',
        },
        {
          code: 'DPS',
          city: 'Bali',
          country: 'Indonesia',
          status: 'Partner Hub',
          note: 'TBA',
          state: 'planned',
        },
        {
          code: 'BKK',
          city: 'Bangkok',
          country: 'Thailand',
          status: 'Partner Hub',
          note: 'TBA',
          state: 'planned',
        },
        {
          code: 'CNX',
          city: 'Chiang Mai',
          country: 'Thailand',
          status: 'Partner Hub',
          note: 'TBA',
          state: 'planned',
        },
      ],
    },
    showdowns: {
      id: 'showdowns',
      heading: 'Upcoming showdowns',
      appLinkLabel: 'Open Live Scoreboard',
      appUrl: '/',
      columns: {
        city: 'City',
        session: 'Session',
        format: 'Format',
        status: 'Status',
        action: 'Action',
      },
      rows: [
        {
          id: 'kl-weekly',
          city: 'Kuala Lumpur',
          session: 'Pickle Pass × Life Journey',
          format: 'Gold, Silver, Bronze brackets',
          status: 'Weekly live',
          actionLabel: 'Reserve Spot',
          mode: 'player',
        },
        {
          id: 'mdn-launch',
          city: 'Medan',
          session: 'Medan Club Showdown',
          format: 'Mixed doubles mixer',
          status: 'Next launch',
          actionLabel: 'Join Waitlist',
          mode: 'player',
        },
        {
          id: 'sea-open',
          city: 'Bali, Bangkok, Chiang Mai',
          session: 'Partner Club Exchange',
          format: 'Winner’s Passport guest entry',
          status: 'Schedule pending',
          actionLabel: 'Express Interest',
          mode: 'player',
        },
      ],
    },
    stay: {
      id: 'stay',
      heading: 'Member-rate Play & Stay',
      body: 'Members access direct preferred rates at KLCC sky-pool suites and partner hotels.',
      imageAlt: 'Petronas Twin Towers and Kuala Lumpur City Centre skyline at dusk',
      highlights: [
        {
          title: 'KLCC sky-pool 3BR suites',
          body: 'Private suite stays for visiting squads and weekend groups.',
        },
        {
          title: 'Partner city hotels',
          body: 'Direct member rates arranged separately at each city hub.',
        },
        {
          title: 'Split-Checkout policy',
          body: 'Court entry and accommodation are booked and paid separately.',
        },
      ],
      complianceNote: 'Pickle Pass Asia operates as a sports club community. Accommodation is booked directly with independent hospitality partners.',
    },
    partner: {
      id: 'partner',
      heading: 'Host a city hub or corporate cup',
      body: 'Connect your venue to the five-city circuit or run a team cup in Kuala Lumpur.',
      primaryCta: 'Partner Your Club',
      secondaryCta: 'Corporate Cup Inquiry',
    },
    footer: {
      brand: 'Pickle Pass Asia',
      category: 'Asia’s Play & Stay Club',
      homeSeries: 'KL Home Series: Pickle Pass × Life Journey',
      scoreboardLabel: 'Live Scoreboard',
      contactLabel: 'WhatsApp Desk',
      links: [
        { label: 'Passport', href: '#passport' },
        { label: 'Showdowns', href: '#showdowns' },
        { label: 'Stay', href: '#stay' },
        { label: 'Partner', href: '#partner' },
      ],
      legal: 'Split-Checkout applies to all club sessions and partner stays.',
      photoCredit: 'Photographs: EasonChou0621 and Walkerssk (CC0, Wikimedia Commons)',
    },
    modal: {
      closeLabel: 'Close',
      tabs: {
        player: 'Join a Showdown',
        partner: 'Partner or Corporate Cup',
      },
      player: {
        title: 'Join a Showdown',
        intro: 'Send your details via WhatsApp to confirm your bracket slot.',
        nameLabel: 'Full name',
        namePlaceholder: 'Your name',
        cityLabel: 'Preferred city hub',
        duprLabel: 'Skill bracket or DUPR',
        duprPlaceholder: 'Example: 3.5 or Silver',
        stayLabel: 'Request member-rate KLCC stay info (separate booking)',
        submitLabel: 'Open WhatsApp Inquiry',
        messageTemplate: ({ name, city, dupr, wantsStay }) =>
          [
            'Hi Pickle Pass Asia, I want to join a Weekly Club Showdown.',
            `Name: ${name}`,
            `City Hub: ${city}`,
            `Level / DUPR: ${dupr || 'To confirm'}`,
            `KLCC suite rate info (separate booking): ${wantsStay ? 'Yes' : 'No'}`,
          ].join('\n'),
      },
      partner: {
        title: 'Partner Your Club / Corporate Cup',
        intro: 'Tell us about your club, hotel, or corporate event team.',
        nameLabel: 'Contact name',
        namePlaceholder: 'Your name',
        orgLabel: 'Club, hotel, or company',
        orgPlaceholder: 'Organization name',
        cityLabel: 'City',
        inquiryTypeLabel: 'Inquiry type',
        inquiryTypes: [
          'Partner Club Hub',
          'Corporate Cup',
          'Partner Hotel Stay',
        ],
        submitLabel: 'Open WhatsApp Inquiry',
        messageTemplate: ({ name, org, city, inquiryType }) =>
          [
            'Hi Pickle Pass Asia, I am reaching out about a partnership.',
            `Name: ${name}`,
            `Organization: ${org}`,
            `City: ${city}`,
            `Inquiry: ${inquiryType}`,
          ].join('\n'),
      },
      validationError: 'Please fill in the required fields before opening WhatsApp.',
      fallbackNotice: 'WhatsApp opens with your pre-filled message ready to send.',
    },
  },
  zh: {
    meta: {
      title: 'Pickle Pass Asia 亚洲跨城匹克球旅居俱乐部',
      description: '每周金银铜公平赛制，赢一场免费踢馆亚洲五大城市，另有会员价 KLCC 天际泳池套房。',
      skipToContent: '跳至正文',
    },
    nav: {
      brand: 'Pickle Pass Asia',
      links: [
        { id: 'passport', label: '通行证', href: '#passport' },
        { id: 'showdowns', label: '周赛', href: '#showdowns' },
        { id: 'stay', label: '住宿', href: '#stay' },
        { id: 'partner', label: '合作', href: '#partner' },
      ],
      langToggle: {
        enLabel: 'EN',
        zhLabel: '中文',
        ariaLabel: '切换语言',
      },
      cta: '报名周赛',
    },
    hero: {
      headline: '亚洲跨城匹克球旅居俱乐部',
      subtitle: '每周公平分组赛，赢一场即可免费踢馆五大城市。',
      primaryCta: '报名周赛',
      secondaryCta: '俱乐部合作',
      imageAlt: '亚洲匹克球选手在深色球场背景前反手挥拍瞬间',
    },
    passport: {
      id: 'passport',
      heading: '冠军通行证玩法',
      promises: [
        {
          number: '01',
          title: '每周俱乐部对抗赛',
          body: 'AI DUPR 智能分级，匹配公平金、银、铜组别。',
        },
        {
          number: '02',
          title: '赢一场，免费踢馆亚洲五大城市。',
          body: '冠军获免费踢馆合作站点资格。',
        },
        {
          number: '03',
          title: '合作俱乐部加会员价 KLCC 住宿。',
          body: '球局与住宿分别向各场馆及合作方直付。',
        },
      ],
      hubsHeading: '五大城市站点',
      hubs: [
        {
          code: 'KL',
          city: '吉隆坡',
          country: '马来西亚',
          status: '主站点',
          note: 'Life Journey 每周开打',
          state: 'home',
        },
        {
          code: 'MDN',
          city: '棉兰',
          country: '印度尼西亚',
          status: '下一站上线',
          note: '即将开放',
          state: 'next',
        },
        {
          code: 'DPS',
          city: '巴厘岛',
          country: '印度尼西亚',
          status: '合作站点',
          note: '待公布',
          state: 'planned',
        },
        {
          code: 'BKK',
          city: '曼谷',
          country: '泰国',
          status: '合作站点',
          note: '待公布',
          state: 'planned',
        },
        {
          code: 'CNX',
          city: '清迈',
          country: '泰国',
          status: '合作站点',
          note: '待公布',
          state: 'planned',
        },
      ],
    },
    showdowns: {
      id: 'showdowns',
      heading: '近期俱乐部周赛',
      appLinkLabel: '打开实时计分板',
      appUrl: '/',
      columns: {
        city: '城市',
        session: '赛站',
        format: '赛制',
        status: '状态',
        action: '操作',
      },
      rows: [
        {
          id: 'kl-weekly',
          city: '吉隆坡',
          session: 'Pickle Pass × Life Journey',
          format: '金、银、铜实力分组',
          status: '每周开打',
          actionLabel: '预约席位',
          mode: 'player',
        },
        {
          id: 'mdn-launch',
          city: '棉兰',
          session: '棉兰俱乐部对抗赛',
          format: '混双循环赛',
          status: '下一站上线',
          actionLabel: '加入候补',
          mode: 'player',
        },
        {
          id: 'sea-open',
          city: '巴厘岛、曼谷、清迈',
          session: '合作俱乐部交流赛',
          format: '冠军通行证免费踢馆',
          status: '排期待公布',
          actionLabel: '登记意向',
          mode: 'player',
        },
      ],
    },
    stay: {
      id: 'stay',
      heading: '会员价打球与住宿',
      body: '会员可单独获取 KLCC 天际泳池套房及合作酒店优选价格。',
      imageAlt: '黄昏时分的吉隆坡双子塔与 KLCC 城市天际线',
      highlights: [
        {
          title: 'KLCC 天际泳池三房套房',
          body: '适合跨城战队与周末球友结伴入住。',
        },
        {
          title: '合作城市酒店',
          body: '各城市站点直接对接会员专属房价。',
        },
        {
          title: '分开结账原则',
          body: '赛事费用与住宿费用分别向对应场馆与合作方直付。',
        },
      ],
      complianceNote: 'Pickle Pass Asia 为纯体育俱乐部社群。住宿须由会员与独立酒店或公寓合作方直接预订。',
    },
    partner: {
      id: 'partner',
      heading: '申请合作站点或企业杯',
      body: '加入五大城市俱乐部联盟，或在吉隆坡定制企业匹克球杯赛。',
      primaryCta: '俱乐部合作',
      secondaryCta: '企业杯咨询',
    },
    footer: {
      brand: 'Pickle Pass Asia',
      category: '亚洲跨城匹克球旅居俱乐部',
      homeSeries: '吉隆坡主站：Pickle Pass × Life Journey',
      scoreboardLabel: '实时计分板',
      contactLabel: 'WhatsApp 联络处',
      links: [
        { label: '通行证', href: '#passport' },
        { label: '周赛', href: '#showdowns' },
        { label: '住宿', href: '#stay' },
        { label: '合作', href: '#partner' },
      ],
      legal: '所有球局报名与合作住宿均采用分开预订与直付。',
      photoCredit: '摄影：EasonChou0621 与 Walkerssk（CC0，Wikimedia Commons）',
    },
    modal: {
      closeLabel: '关闭',
      tabs: {
        player: '报名周赛',
        partner: '俱乐部合作或企业杯',
      },
      player: {
        title: '报名周赛',
        intro: '通过 WhatsApp 发送您的信息以确认分组席位。',
        nameLabel: '姓名',
        namePlaceholder: '请输入姓名',
        cityLabel: '意向城市站点',
        duprLabel: '水平或 DUPR',
        duprPlaceholder: '例：3.5 或银组',
        stayLabel: '同时咨询会员价 KLCC 住宿（分开预订）',
        submitLabel: '打开 WhatsApp 发送',
        messageTemplate: ({ name, city, dupr, wantsStay }) =>
          [
            '您好 Pickle Pass Asia，我想报名每周俱乐部对抗赛。',
            `姓名：${name}`,
            `意向站点：${city}`,
            `水平 / DUPR：${dupr || '待确认'}`,
            `咨询会员价 KLCC 套房（分开预订）：${wantsStay ? '是' : '否'}`,
          ].join('\n'),
      },
      partner: {
        title: '俱乐部合作 / 企业杯',
        intro: '请填写您的俱乐部、酒店或企业活动信息。',
        nameLabel: '联系人',
        namePlaceholder: '请输入姓名',
        orgLabel: '俱乐部、酒店或公司',
        orgPlaceholder: '请输入名称',
        cityLabel: '所在城市',
        inquiryTypeLabel: '合作类型',
        inquiryTypes: [
          '合作俱乐部站点',
          '企业杯赛事',
          '合作酒店住宿',
        ],
        submitLabel: '打开 WhatsApp 发送',
        messageTemplate: ({ name, org, city, inquiryType }) =>
          [
            '您好 Pickle Pass Asia，我想洽谈合作。',
            `联系人：${name}`,
            `单位：${org}`,
            `城市：${city}`,
            `类型：${inquiryType}`,
          ].join('\n'),
      },
      validationError: '请先填写必填项后再打开 WhatsApp。',
      fallbackNotice: '点击后将打开 WhatsApp 并预填咨询内容。',
    },
  },
};

export default CONTENT;
