/**
 * Pickle Pass Asia bilingual content store (EN + ZH).
 * Direction: MLP Sports Broadcast + Racquet Club Daylight.
 * Locked to Al Ries positioning, split-checkout club compliance,
 * strict public privacy, and CC BY-SA 4.0 Wikimedia attribution.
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
    hero: './assets/hero-court-daylight.jpg',
    rally: './assets/doubles-club-rally.jpg',
    stay: './assets/klcc-stay-pool.jpg',
  },
};

export const CONTENT = {
  en: {
    meta: {
      title: 'Pickle Pass Asia',
      description: 'Asia’s Play & Stay Club. Weekly club showdowns across five Asian cities with member-rate KLCC stays.',
      skipToContent: 'Skip to content',
    },
    ticker: {
      ariaLabel: 'Five city circuit',
      items: [
        { code: 'KL', label: 'Home Hub', status: 'Weekly Thu', href: '#circuit', tone: 'home' },
        { code: 'MDN', label: 'Medan', status: 'Next', href: '#circuit', tone: 'next' },
        { code: 'DPS', label: 'Bali', status: '', href: '#circuit', tone: 'planned' },
        { code: 'BKK', label: 'Bangkok', status: '', href: '#circuit', tone: 'planned' },
        { code: 'CNX', label: 'Chiang Mai', status: '', href: '#circuit', tone: 'planned' },
      ],
    },
    nav: {
      brand: 'Pickle Pass Asia',
      links: [
        { id: 'passport', label: 'Passport', href: '#passport' },
        { id: 'showdowns', label: 'Showdowns', href: '#showdowns' },
        { id: 'stay', label: 'Play & Stay', href: '#stay' },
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
      imageAlt: 'Sunlit outdoor pickleball doubles match on blue and green courts with palm trees and spectators',
      matchday: {
        city: 'Kuala Lumpur',
        rows: [
          { label: 'Venue', value: 'Life Journey Home Hub' },
          { label: 'Schedule', value: 'Weekly Thu' },
          { label: 'Format', value: 'Gold, Silver, Bronze' },
        ],
        cta: 'Reserve Spot',
        presetCity: 'Kuala Lumpur',
      },
    },
    passport: {
      id: 'passport',
      heading: 'How Winner’s Passport works',
      promises: [
        {
          icon: 'brackets',
          title: 'Weekly Club Showdowns',
          body: 'AI DUPR seeding for fair Gold, Silver, Bronze brackets.',
        },
        {
          icon: 'passport',
          title: 'Win once. Play free in 5 Asian cities.',
          body: 'Winners earn free guest play across partner hubs.',
        },
        {
          icon: 'stay',
          title: 'Partner clubs plus member-rate KLCC stays.',
          body: 'Booked directly with each venue and partner residence.',
        },
      ],
      rallyImageAlt: 'Active outdoor pickleball doubles rallies across sunlit blue courts with hospitality cabanas',
      rallyCaption: 'Bright community doubles play on outdoor blue courts.',
      hubsHeading: 'Five city hubs',
      hubs: [
        {
          code: 'KL',
          city: 'Kuala Lumpur',
          country: 'Malaysia',
          status: 'Weekly live',
          note: 'Life Journey weekly play',
          state: 'home',
        },
        {
          code: 'MDN',
          city: 'Medan',
          country: 'Indonesia',
          status: 'Next launch',
          note: 'Opening soon',
          state: 'next',
        },
        {
          code: 'DPS',
          city: 'Bali',
          country: 'Indonesia',
          status: 'Partner hub',
          note: 'TBA',
          state: 'planned',
        },
        {
          code: 'BKK',
          city: 'Bangkok',
          country: 'Thailand',
          status: 'Partner hub',
          note: 'TBA',
          state: 'planned',
        },
        {
          code: 'CNX',
          city: 'Chiang Mai',
          country: 'Thailand',
          status: 'Partner hub',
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
          status: 'Weekly Thu',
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
      body: 'Direct preferred rates at KLCC sky-pool suites and partner hotels.',
      imageAlt: 'Daylight view of the KLCC precinct, Lake Symphony fountains, and Suria KLCC under blue sky',
      caption: 'KLCC precinct, Lake Symphony, and Suria KLCC in daylight.',
      highlights: [
        {
          title: 'KLCC sky-pool 3BR suites',
          body: 'Private suites for visiting squads.',
        },
        {
          title: 'Partner city hotels',
          body: 'Member rates at each hub.',
        },
        {
          title: 'Split-Checkout policy',
          body: 'Play and stay billed separately.',
        },
      ],
      complianceNote: 'Sports club community. Lodging booked directly with independent partners.',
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
        { label: 'Play & Stay', href: '#stay' },
        { label: 'Partner', href: '#partner' },
      ],
      legal: 'Split-Checkout applies to all club sessions and partner stays.',
      photoCredit: {
        prefix: 'Photographs via Wikimedia Commons:',
        links: [
          {
            label: 'Bryceppa',
            href: 'https://commons.wikimedia.org/wiki/File:Newport_Beach_Doubles_Shootout_Amateur_Play.jpg',
          },
          {
            label: 'Erictleung',
            href: 'https://commons.wikimedia.org/wiki/File:Pickleball_courts_at_Wollman_Rink_April_2025.jpg',
          },
          {
            label: 'Marcin Konsek',
            href: 'https://commons.wikimedia.org/wiki/File:2016_Kuala_Lumpur,_Park_KLCC_i_Suria_KLCC.jpg',
          },
        ],
        licenseLabel: 'CC BY-SA 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      },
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
    ticker: {
      ariaLabel: '五大城市巡回站点',
      items: [
        { code: 'KL', label: '主站点', status: '每周四', href: '#circuit', tone: 'home' },
        { code: 'MDN', label: '棉兰', status: '下一站', href: '#circuit', tone: 'next' },
        { code: 'DPS', label: '巴厘岛', status: '', href: '#circuit', tone: 'planned' },
        { code: 'BKK', label: '曼谷', status: '', href: '#circuit', tone: 'planned' },
        { code: 'CNX', label: '清迈', status: '', href: '#circuit', tone: 'planned' },
      ],
    },
    nav: {
      brand: 'Pickle Pass Asia',
      links: [
        { id: 'passport', label: '通行证', href: '#passport' },
        { id: 'showdowns', label: '周赛', href: '#showdowns' },
        { id: 'stay', label: '打球与住宿', href: '#stay' },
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
      imageAlt: '阳光下的户外蓝绿匹克球双打赛场，椰林与观众环绕',
      matchday: {
        city: '吉隆坡',
        rows: [
          { label: '场馆', value: 'Life Journey 主站点' },
          { label: '时间', value: '每周四开打' },
          { label: '组别', value: '金、银、铜组' },
        ],
        cta: '预约席位',
        presetCity: 'Kuala Lumpur',
      },
    },
    passport: {
      id: 'passport',
      heading: '冠军通行证玩法',
      promises: [
        {
          icon: 'brackets',
          title: '每周俱乐部对抗赛',
          body: 'AI DUPR 分级，匹配公平的金、银、铜组别。',
        },
        {
          icon: 'passport',
          title: '赢一场，免费踢馆亚洲五大城市。',
          body: '冠军可获合作站点免费踢馆资格。',
        },
        {
          icon: 'stay',
          title: '合作俱乐部加会员价 KLCC 住宿。',
          body: '球局与住宿向各合作方分别直付。',
        },
      ],
      rallyImageAlt: '阳光下蓝色户外球场上的社区双打对抗与白色休息篷',
      rallyCaption: '户外蓝色球场上的社区双打对决。',
      hubsHeading: '五大城市站点',
      hubs: [
        {
          code: 'KL',
          city: '吉隆坡',
          country: '马来西亚',
          status: '每周开打',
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
          status: '每周四开打',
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
      body: 'KLCC 天际泳池套房及合作酒店直享会员优选价。',
      imageAlt: '晴朗白天下的 KLCC 商圈、湖畔喷泉与阳光广场景观',
      caption: '白昼下的 KLCC 商圈、湖畔喷泉与阳光广场实景。',
      highlights: [
        {
          title: 'KLCC 天际泳池三房套房',
          body: '适合跨城战队结伴入住。',
        },
        {
          title: '合作城市酒店',
          body: '各城市站点直享会员房价。',
        },
        {
          title: '分开结账原则',
          body: '球局与住宿费用分开直付。',
        },
      ],
      complianceNote: '纯体育俱乐部社群，住宿由会员向独立合作方直接预订。',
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
        { label: '打球与住宿', href: '#stay' },
        { label: '合作', href: '#partner' },
      ],
      legal: '所有球局报名与合作住宿均采用分开预订与直付。',
      photoCredit: {
        prefix: '图片来源 Wikimedia Commons：',
        links: [
          {
            label: 'Bryceppa',
            href: 'https://commons.wikimedia.org/wiki/File:Newport_Beach_Doubles_Shootout_Amateur_Play.jpg',
          },
          {
            label: 'Erictleung',
            href: 'https://commons.wikimedia.org/wiki/File:Pickleball_courts_at_Wollman_Rink_April_2025.jpg',
          },
          {
            label: 'Marcin Konsek',
            href: 'https://commons.wikimedia.org/wiki/File:2016_Kuala_Lumpur,_Park_KLCC_i_Suria_KLCC.jpg',
          },
        ],
        licenseLabel: 'CC BY-SA 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      },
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
