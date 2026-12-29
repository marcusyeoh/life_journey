/**
 * Pickle Pass Asia content store (English).
 * Direction: Apple.com Marcom Interactive.
 * Locked to Al Ries positioning, split-checkout club compliance,
 * strict public privacy, and original bespoke visual assets.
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
      description: 'Asia’s Play & Stay Club. Weekly club showdowns across five Asian cities with member-rate KLCC stays.',
      skipToContent: 'Skip to content',
    },
    nav: {
      brand: 'Pickle Pass Asia',
      links: [
        { id: 'passport', label: 'Passport', href: '#passport' },
        { id: 'showdowns', label: 'Showdowns', href: '#showdowns' },
        { id: 'stay', label: 'Play & Stay', href: '#stay' },
        { id: 'partner', label: 'Partner', href: '#partner' },
      ],
      cta: 'Join a Showdown',
    },
    hero: {
      headline: 'Asia’s Play\u00A0&\u00A0Stay Club',
      subtitle: 'Win free play across five cities at weekly club showdowns.',
      primaryCta: 'Join a Showdown',
      secondaryCta: 'Partner Your Club',
      imageAlt: 'Southeast Asian pickleball player in a relaxed standing ready pose wearing a tailored ivory ribbed tank, pleated ivory court skirt, slim gold watch, white ribbed crew socks, and white court sneakers with a matte carbon paddle at a concrete-and-teak tropical racquet club',
      videoControls: {
        pause: 'Pause background video',
        play: 'Play background video',
      },
    },
    passport: {
      id: 'passport',
      heading: 'Winner’s Passport',
      lead: 'Win once. Play free across five Asian cities.',
      imageAlt: 'Forest-green pebble-leather passport sleeve with debossed diamond-court emblem and brushed dark-titanium pass card accented in warm peach-sand, resting beside a matte carbon-fiber paddle edge and bright optic volt-yellow-green 48-hole outdoor pickleball on honed limestone',
      promises: [
        {
          title: 'Weekly club showdowns',
          body: 'AI DUPR seeding for fair Gold, Silver, Bronze brackets.',
        },
        {
          title: 'Free play in five cities',
          body: 'Winners earn free guest play across partner hubs.',
        },
        {
          title: 'Member-rate KLCC stays',
          body: 'Direct preferred rates booked with partner residences.',
        },
      ],
    },
    community: {
      id: 'community',
      heading: 'Weekly Club Showdowns',
      body: 'KL Home Series: Pickle Pass × Life Journey, every Thursday.',
      imageAlt: 'Two Southeast Asian pickleball players in tailored ivory ribbed tank with pleated court skirt and forest-green knit polo with navy shorts walking beside the net after a point at a tropical concrete-and-teak private racquet club',
      hubs: [
        {
          code: 'KL',
          city: 'Kuala Lumpur',
          status: 'Weekly Thu',
          note: 'Life Journey',
          state: 'home',
        },
        {
          code: 'MDN',
          city: 'Medan',
          status: 'Next launch',
          note: 'Opening soon',
          state: 'next',
        },
        {
          code: 'DPS',
          city: 'Bali',
          status: 'Partner hub',
          note: 'TBA',
          state: 'planned',
        },
        {
          code: 'BKK',
          city: 'Bangkok',
          status: 'Partner hub',
          note: 'TBA',
          state: 'planned',
        },
        {
          code: 'CNX',
          city: 'Chiang Mai',
          status: 'Partner hub',
          note: 'TBA',
          state: 'planned',
        },
      ],
    },
    showdowns: {
      id: 'showdowns',
      heading: 'Upcoming Showdowns',
      appLinkLabel: 'Live Scoreboard',
      appUrl: 'https://www.lifejourneypickleball.com/',
      rows: [
        {
          id: 'kl-weekly',
          city: 'Kuala Lumpur',
          presetCity: 'Kuala Lumpur',
          session: 'Pickle Pass × Life Journey',
          format: 'Gold, Silver, Bronze brackets',
          status: 'Weekly Thu',
          actionLabel: 'Reserve Spot',
          mode: 'player',
        },
        {
          id: 'mdn-launch',
          city: 'Medan',
          presetCity: 'Medan',
          session: 'Medan Club Showdown',
          format: 'Mixed doubles mixer',
          status: 'Next launch',
          actionLabel: 'Join Waitlist',
          mode: 'player',
        },
        {
          id: 'sea-open',
          city: 'Bali, Bangkok, Chiang Mai',
          presetCity: 'Bali',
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
      imageAlt: 'Serene overcast high-rise rooftop infinity pool with wind-rippled water, honed basalt coping, and weathered teak daybed overlooking the Petronas Twin Towers skyline in soft tropical haze',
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
      credit: 'Original visuals produced for Pickle Pass Asia.',
    },
    modal: {
      closeLabel: 'Close',
      tabs: {
        player: 'Join a Showdown',
        partner: 'Partner or Corporate Cup',
      },
      player: {
        title: 'Reserve a spot',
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
        title: 'Club partnerships',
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
};

export default CONTENT;
