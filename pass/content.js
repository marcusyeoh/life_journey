/**
 * Pickle Pass Asia content store (English).
 * Direction: Apple.com Marcom Interactive × Heritage Racquet Club.
 * Refined private racquet club copy aligned to KL Inbound & Malaysia–Medan
 * Outbound retreats, Founding Circle two-tier passes, and bespoke visual assets.
 */

export const SITE_CONFIG = {
  brand: 'Pickle Pass Asia',
  domain: 'picklepass.asia',
  klHomeSeries: 'Pickle Pass × Life Journey',
  scoreboardUrl: 'https://www.lifejourneypickleball.com/',
  /**
   * Leave empty until verified E.164 digits (no leading +) are supplied.
   * With empty string, https://wa.me/?text=... opens WhatsApp pre-filled so the sender selects the recipient.
   */
  whatsappNumber: '',
  lang: 'en',
  assets: {
    heroPoster: './assets/hero-court-poster.jpg',
    heroVideo: './assets/hero-court-loop.mp4',
    passportObject: './assets/passport-object.jpg',
    clubRally: './assets/club-rally.jpg',
    klccStay: './assets/klcc-infinity-stay.jpg',
  },
};

export const CONTENT = {
  en: {
    meta: {
      title: 'Pickle Pass Asia',
      description: 'Asia’s Private Play & Stay Racquet Club. Curated Kuala Lumpur and Medan pickleball retreats, Winner’s Pass privileges, KLCC sky-pool suites, and signature Showdown Cups.',
      skipToContent: 'Skip to content',
    },
    nav: {
      brand: 'Pickle Pass Asia',
      links: [
        { id: 'packages', label: 'Packages', href: '#packages' },
        { id: 'stay', label: 'Play & Stay', href: '#stay' },
        { id: 'passport', label: 'Winner’s Pass', href: '#passport' },
        { id: 'showdowns', label: 'Showdowns', href: '#showdowns' },
        { id: 'partner', label: 'Partner', href: '#partner' },
      ],
      cta: 'Reserve',
    },
    hero: {
      headline: 'Asia’s Play\u00A0&\u00A0Stay Club',
      subtitle: 'Curated pickleball retreats, private club exchanges, and Winner’s Pass privileges across Kuala Lumpur, Medan, and beyond.',
      primaryCta: 'Reserve Your Stay',
      secondaryCta: 'Partner Your Club',
      imageAlt: 'Southeast Asian pickleball player in a relaxed standing ready pose wearing a tailored ivory ribbed tank, pleated ivory court skirt, slim gold watch, white ribbed crew socks, and white court sneakers with a matte carbon paddle at a concrete-and-teak tropical racquet club',
      videoControls: {
        pause: 'Pause background video',
        play: 'Play background video',
      },
    },
    passport: {
      id: 'passport',
      heading: 'Winner’s Pass',
      lead: 'Play, dine, and unwind across Asia’s premier racquet destinations.',
      imageAlt: 'Forest-green pebble-leather pass sleeve with debossed diamond-court emblem and brushed dark-titanium pass card accented in warm peach-sand, resting beside a matte carbon-fiber paddle edge and bright optic volt-yellow-green 48-hole outdoor pickleball on honed limestone',
      promises: [
        {
          title: 'Elevated club play',
          body: 'Skill-matched sessions, King Court to test the strongest players, and our Gold, Silver & Bronze Showdown Cup — competitive play without DUPR pressure.',
        },
        {
          title: 'Five-city circuit',
          body: 'Anchored in Kuala Lumpur with Medan debuting in January 2027, plus complimentary guest court access across partner hubs for Showdown winners.',
        },
        {
          title: 'Play, dine & unwind',
          body: 'KLCC sky-pool suites, curated Kuala Lumpur dining, and private group recovery massage after every match.',
        },
      ],
    },
    community: {
      id: 'community',
      heading: 'The Five-City Circuit',
      body: 'Anchored at KWC Kuala Lumpur — weekly club showdowns alongside bespoke 3D2N–5D4N Southeast Asian retreats.',
      imageAlt: 'Two Southeast Asian pickleball players in tailored ivory ribbed tank with pleated court skirt and forest-green knit polo with navy shorts walking beside the net after a point at a tropical concrete-and-teak private racquet club',
      hubs: [
        {
          code: 'KUL',
          city: 'Kuala Lumpur',
          status: 'Flagship Hub',
          note: 'KWC × Life Journey',
          state: 'home',
        },
        {
          code: 'MDN',
          city: 'Medan',
          status: 'Jan 2027',
          note: 'Malaysia–Medan Retreat',
          state: 'next',
        },
        {
          code: 'DPS',
          city: 'Bali',
          status: 'Partner Club',
          note: 'By Invitation',
          state: 'planned',
        },
        {
          code: 'BKK',
          city: 'Bangkok',
          status: 'Partner Club',
          note: 'By Invitation',
          state: 'planned',
        },
        {
          code: 'CNX',
          city: 'Chiang Mai',
          status: 'Partner Club',
          note: 'By Invitation',
          state: 'planned',
        },
      ],
    },
    showdowns: {
      id: 'showdowns',
      heading: 'Showdowns & Retreats',
      appLinkLabel: 'Live Scoreboard',
      appUrl: 'https://www.lifejourneypickleball.com/',
      rows: [
        {
          id: 'kl-weekly',
          city: 'Kuala Lumpur',
          presetCity: 'Kuala Lumpur',
          presetPass: 'KL Play Pass (From RM 690)',
          session: 'The Kuala Lumpur Retreat',
          format: 'King Court, curated social play & Gold/Silver/Bronze Showdown Cup',
          status: 'Now Open',
          actionLabel: 'Reserve',
          mode: 'player',
        },
        {
          id: 'mdn-launch',
          city: 'Medan',
          presetCity: 'Medan',
          presetPass: 'Malaysia–Medan Retreat Waitlist',
          session: 'Malaysia–Medan Club Exchange',
          format: '3D2N–4D3N five-star stays, local club matches & heritage dining',
          status: 'Jan 2027',
          actionLabel: 'Join Waitlist',
          mode: 'player',
        },
        {
          id: 'sea-open',
          city: 'Bali, Bangkok, Chiang Mai',
          presetCity: 'Bali',
          presetPass: 'Weekly Club Showdown',
          session: 'Regional Club Exchange',
          format: 'Winner’s Pass guest privileges across partner hubs',
          status: 'Upcoming',
          actionLabel: 'Inquire',
          mode: 'player',
        },
      ],
    },
    stay: {
      id: 'stay',
      heading: 'Stay, Dine & Unwind',
      body: 'KLCC sky-pool residences, curated Kuala Lumpur gastronomy, and private post-match recovery massage.',
      imageAlt: 'Serene overcast high-rise rooftop infinity pool with wind-rippled water, honed basalt coping, and weathered teak daybed overlooking the Petronas Twin Towers skyline in soft tropical haze',
      highlights: [
        {
          title: 'KLCC sky-pool suites',
          body: 'Private 2BR & 3BR skyline residences for 4–6 guests with zero security deposit, alongside partner Bukit Bintang hotels.',
        },
        {
          title: 'Curated KL dining',
          body: 'Hosted post-Showdown Cup tables celebrating Kuala Lumpur’s finest Halal and Non-Halal local cuisine.',
        },
        {
          title: 'Post-match recovery massage',
          body: '60-minute restorative foot or body massage minutes from the courts, with private group seating for 6–12 guests.',
        },
      ],
      complianceNote: 'Curated Kuala Lumpur residences and partner stays arranged seamlessly through licensed hospitality and travel partners.',
    },
    packages: {
      id: 'packages',
      heading: 'The Kuala Lumpur Experience',
      lead: 'Two streamlined passes starting from 3D2N — including premium stay, curated dining, and 3+ hours of daily court time (flexible 3D2N–5D4N).',
      regularPriceSrPrefix: 'Regular price ',
      tiers: [
        {
          id: 'play',
          featured: false,
          badge: 'Founding Circle',
          name: 'Play Pass',
          pricePrefix: 'From',
          price: 'RM 690',
          regularPrice: 'RM 890',
          priceNote: '/ guest · 3D2N · 6+ delegation rate',
          summary: 'Seamless courts, skyline suites, and hosted Kuala Lumpur hospitality — every detail handled.',
          ctaLabel: 'Reserve Play Pass',
          presetPass: 'KL Play Pass (From RM 690)',
          features: [
            'KLCC sky-pool suites (2BR & 3BR) or partner hotels with zero security deposit, plus private KLIA airport transfers',
            '3+ hours daily on all-weather KWC home courts & curated KL club exchanges — King Court to challenge the best players alongside social courts (extra playtime on request)',
            'Signature Showdown Cup (Gold, Silver & Bronze divisions) against matched local club players with winner’s awards',
            'Hosted Kuala Lumpur dining experience with Halal and Non-Halal culinary curation',
            'Arrival Player Kit: signature court jersey, performance overgrip & carry bag',
          ],
        },
        {
          id: 'pro',
          featured: true,
          badge: 'Signature · Founding Circle',
          name: 'Pro Pass',
          pricePrefix: 'From',
          price: 'RM 890',
          regularPrice: 'RM 1,150',
          priceNote: '/ guest · 3D2N · 6+ delegation rate',
          summary: 'The complete Play Pass experience, elevated with resident coaching and post-match recovery massage.',
          ctaLabel: 'Reserve Pro Pass',
          presetPass: 'KL Pro Pass (From RM 890)',
          features: [
            'Full Play Pass inclusions (skyline suites, private airport transfers, courts, Showdown Cup, hosted dinner & arrival kit)',
            '2-hour small-group tactical clinics & guided drills led by our resident KL coaches',
            '60-minute post-match recovery massage (foot or body, private seating for 6–12 guests)',
            'Second limited-edition club jersey from our three-piece capsule collection',
          ],
        },
      ],
      perks: [
        {
          title: 'Companion Pass — From RM 490',
          regularPrice: 'RM 620',
          body: 'KLCC suite stay, private KLIA transfers, hosted club dinner, and a curated Kuala Lumpur city itinerary.',
        },
        {
          title: 'Club Captain Privilege — Up to Complimentary',
          body: '10% off per visiting player hosted — bring a 10-player delegation and your pass is 100% complimentary.',
        },
        {
          title: 'Bespoke Enhancements',
          body: '4★–5★ boutique hotel upgrades, extended court sessions, private 1-on-1 coaching, limited-edition club jerseys, recovery massage, dedicated private chauffeur, and curated late-night KL culinary tours.',
        },
      ],
      footnote: 'Founding Circle rates are reserved for our first five visiting club delegations (6+ guests); smaller parties join hosted KL sessions. Flexible 3D2N–5D4N stays · 50% retainer to confirm, balance 14 days prior via cross-border QR or card · Complimentary guest substitutions up to 48 hours before arrival.',
    },
    partner: {
      id: 'partner',
      heading: 'Host a City Hub or Corporate Cup',
      body: 'Align your racquet club, luxury hotel, or executive team with our Kuala Lumpur, Medan, and regional circuit.',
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
        { label: 'Packages', href: '#packages' },
        { label: 'Play & Stay', href: '#stay' },
        { label: 'Winner’s Pass', href: '#passport' },
        { label: 'Showdowns', href: '#showdowns' },
        { label: 'Partner', href: '#partner' },
      ],
      legal: 'All Kuala Lumpur and Medan retreats are arranged through licensed hospitality and travel partners.',
      credit: 'Original visuals produced for Pickle Pass Asia.',
    },
    modal: {
      closeLabel: 'Close',
      tabs: {
        player: 'Reserve a Stay',
        partner: 'Club & Corporate Inquiries',
      },
      player: {
        title: 'Reserve your experience',
        intro: 'Share your preferred dates, delegation size, and pass tier via WhatsApp — our concierge will confirm availability.',
        nameLabel: 'Full name',
        namePlaceholder: 'Your name',
        passLabel: 'Package / Session',
        passOptions: [
          { value: 'KL Play Pass (From RM 690)', label: 'KL Play Pass (From RM 690)' },
          { value: 'KL Pro Pass (From RM 890)', label: 'KL Pro Pass (From RM 890)' },
          { value: 'Companion Pass (From RM 490)', label: 'Companion Pass (From RM 490)' },
          { value: 'Malaysia–Medan Retreat Waitlist', label: 'Malaysia–Medan Retreat Waitlist' },
          { value: 'Weekly Club Showdown', label: 'Weekly Club Showdown' },
        ],
        durationLabel: 'Trip length',
        durationOptions: [
          { value: '3D2N', label: '3D2N' },
          { value: '4D3N', label: '4D3N (Popular)' },
          { value: '5D4N', label: '5D4N' },
          { value: '1-Day Showdown / Custom', label: '1-Day Showdown / Custom' },
        ],
        dateLabel: 'Preferred date',
        cityLabel: 'Preferred city hub',
        duprLabel: 'Group size & DUPR benchmark',
        duprPlaceholder: 'e.g. 6 pax, ~3.0–3.5',
        submitLabel: 'Continue to WhatsApp Concierge',
        messageTemplate: ({ name, pass, duration, date, city, dupr }) =>
          [
            'Hi Pickle Pass Asia, I would like to reserve a stay.',
            `Name: ${name}`,
            `Package / Session: ${pass}`,
            `Trip Length: ${duration}`,
            `Preferred Date: ${date || 'Flexible / To confirm'}`,
            `City Hub: ${city}`,
            `Group & Level: ${dupr || 'To confirm'}`,
          ].join('\n'),
      },
      partner: {
        title: 'Partnerships & Corporate Cups',
        intro: 'Introduce your club, hospitality property, or executive team.',
        nameLabel: 'Contact name',
        namePlaceholder: 'Your name',
        orgLabel: 'Club, hotel, or company',
        orgPlaceholder: 'Organization name',
        cityLabel: 'City',
        inquiryTypeLabel: 'Inquiry type',
        inquiryTypes: [
          'Partner Club Hub',
          'Corporate Cup',
          'Partner Hotel / Suites',
        ],
        submitLabel: 'Continue to WhatsApp Concierge',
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
};

export default CONTENT;
