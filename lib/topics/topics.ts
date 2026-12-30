/**
 * Topic pages (/topics): one page per policy subject. This file is the only list of topics and of the words
 * that put a record on one.
 *
 *   billTitle  matched against a "RELATING TO …" title. These are short and formal, so single words are safe.
 *   phrases    matched against any measure's title and description, and an article's headline, description and feed
 *              categories. Running text is looser, so these are words that rarely mean anything else.
 *
 * Both are alternations for Postgres `~*`, applied between word boundaries (topicRegex). Matching happens when a
 * page is read: nothing is stored, so editing a list changes the page at once. A record can be on several topics.
 */
export interface Topic {
  slug: string
  label: string
  description: string
  billTitle: string
  phrases: string
}

export const TOPICS: Topic[] = [
  {
    slug: 'housing', label: 'Housing and homelessness',
    description: 'Affordable housing, rentals and evictions, housing finance, and homelessness services.',
    billTitle: 'housing|homeless(ness)?|landlord.?tenant|rent|rental|dwelling units?|foreclosures?|mortgages?|kauhale',
    phrases: 'affordable housing|housing (crisis|development|project|market|costs?)|public housing|rental housing|workforce housing|homeless(ness)?|landlords?|evictions?|kauhale|low-income housing|first-time home ?buyers?',
  },
  {
    slug: 'health', label: 'Health care',
    description: 'Hospitals, health insurance and Medicaid, mental health, and the health workforce.',
    billTitle: 'health|health ?care|medicaid|med-quest|hospitals?|physicians?|nurs(es|ing)|psycholog(y|ists?)|pharmac(y|ies|ists?)|prescription drugs?|dental|medical|telehealth|kupuna care',
    phrases: 'health ?care (costs?|workers?|systems?|providers?|access|workforce|coverage)|affordable care act|hmsa|medicaid|med-quest|mental health|behavioral health|health insurance|hospital (system|merger|beds|association|staffing|funding)|rural hospitals?|physician shortage|telehealth|pharmacists?',
  },
  {
    slug: 'education', label: 'Education',
    description: 'Public and charter schools, early learning, and the University of Hawaiʻi.',
    billTitle: 'education|schools?|early learning|preschools?|teachers?|university of hawaii|students?|charter schools?|libraries',
    phrases: 'public schools?|charter schools?|department of education|board of education|school meals|preschools?|early learning|teacher (shortage|housing|pay)|university of hawai.?i (system|board|regents)|board of regents',
  },
  {
    slug: 'energy', label: 'Energy and utilities',
    description: 'Electric utilities, renewable energy, fuel, and the Public Utilities Commission.',
    billTitle: 'energy|utilit(y|ies)|electric(ity)?|solar|geothermal|hydrogen|public utilities commission|fuels?|liquefied natural gas|wheeling',
    phrases: 'renewable energy|clean energy|public utilities commission|hawaiian electric|electric(ity)? (rates?|bills?|utilit(y|ies)|grid)|geothermal|rooftop solar|solar (farm|project|energy)|liquefied natural gas|energy (storage|efficiency)|power outages?',
  },
  {
    slug: 'water', label: 'Water and wastewater',
    description: 'Water rights and supply, stream diversions, cesspools and sewers, and Red Hill.',
    billTitle: 'water|water code|wastewater|cesspools?|stormwater|red hill|dams?|reservoirs?|irrigation',
    phrases: 'drinking water|water (code|rights|supply|resources?|system|rates|quality)|wastewater|cesspools?|sewage|stormwater|red hill|stream diversions?|aquifers?|reservoirs?|board of water supply',
  },
  {
    slug: 'land', label: 'Land use and development',
    description: 'Land use districts, public lands, permitting, historic preservation, and shoreline rules.',
    billTitle: 'land use|land use commission|public lands?|zoning|historic preservation|(building )?permits?|permitting|hawaii community development authority|land and natural resources|counties|subdivisions?|shorelines?|coastal zone management',
    phrases: 'land use (commission|district|boundary)|public lands?|zoning|building permits?|historic preservation|special management area|shoreline (setback|certification)|community development authority|board of land and natural resources',
  },
  {
    slug: 'hawaiian-affairs', label: 'Native Hawaiian affairs',
    description: 'Hawaiian home lands, the Office of Hawaiian Affairs, burials, and ʻōlelo Hawaiʻi.',
    billTitle: 'hawaiian home lands|hawaiian homes|office of hawaiian affairs|(native )?hawaiians?|hawaiian (language|culture|affairs)|burials?|iwi kupuna|ceded lands|kahoolawe|mauna kea',
    phrases: 'native hawaiians?|hawaiian home ?lands|hawaiian homes commission|office of hawaiian affairs|iwi kupuna|ceded lands?|mauna ?kea|.?olelo hawai.?i|hawaiian language|kaho.?olawe',
  },
  {
    slug: 'environment', label: 'Environment and climate',
    description: 'Climate change, conservation, invasive species, fisheries, and pollution.',
    billTitle: 'environment(al)?( protection)?|climate( change)?|natural resources|invasive species|biosecurity|conservation|wildlife|fish(ing|eries)?|aquatic|coral|ocean|pesticides?|pollution|recycling|solid waste|plastics?|waste management|carbon|coqui',
    phrases: 'climate (change|adaptation|resilience)|sea level rise|invasive species|endangered species|coral reefs?|conservation (land|district)|coconut rhinoceros beetles?|coqui|little fire ants?|pesticides?|landfills?|recycling|environmental impact statement|marine (sanctuary|monument|life)',
  },
  {
    slug: 'agriculture', label: 'Agriculture and food',
    description: 'Farming, agricultural land, food security, and livestock.',
    billTitle: 'agricultur(e|al)|farm(s|ers?|ing)?|food|livestock|coffee|aquaculture|taro|ranch(es|ing)?|supplemental nutrition assistance program',
    phrases: 'agricultur(e|al)|farmers|farmland|food (security|insecurity|production|hub)|ranchers|livestock|aquaculture|taro|kalo',
  },
  {
    slug: 'tourism', label: 'Tourism',
    description: 'The Hawaiʻi Tourism Authority, hotels, vacation rentals, and visitor fees.',
    billTitle: 'tourism|tourists?|visitors?|transient (accommodations?|vacation)|hotels?|short-term rentals?|hawaii tourism authority|convention center|time ?shares?',
    phrases: 'tourism|visitor (industry|arrivals|spending|fees?)|vacation rentals?|short-term rentals?|transient accommodations?|hotel workers|convention center|green fee',
  },
  {
    slug: 'transportation', label: 'Transportation',
    description: 'Roads and traffic safety, Honolulu rail, harbors, airports, and interisland travel.',
    billTitle: 'transportation|motor vehicles?|traffic|highways?|airports?|harbors?|vehicles?|driver.?s licens(es?|ing)|pedestrians?|bicycles?|electric bicycles?|parking|aeronautics|aviation|aircraft|rail|mass transit|towing|mopeds?|ferr(y|ies)|commercial driver.?s? licens(es?|ing)',
    phrases: 'department of transportation|honolulu (rail|authority for rapid transportation)|skyline|traffic (safety|fatalit(y|ies)|deaths)|pedestrian safety|e-bikes?|electric bicycles?|harbors division|airports?|inter-?island (flights?|ferry|shipping)|young brothers|thebus|tour helicopters?',
  },
  {
    slug: 'public-safety', label: 'Public safety and justice',
    description: 'Police, courts, prisons, firearms, fireworks, and crime.',
    billTitle: 'law enforcement|public safety|firearms?|fireworks|crimes?|criminal( .*)?|penal code|sentencing|corrections|correctional( .*)?|prisons?|police|sexual (assault|exploitation|offenses)|domestic (abuse|violence)|property forfeiture|judiciary|courts?|bail|parole|juvenile justice|offenses?|theft|human trafficking|search and rescue',
    phrases: 'law enforcement (agenc(y|ies)|officers?)|police (chief|commission|department|reform|misconduct)|illegal fireworks|firearms?|gun (violence|laws?)|correctional (facility|center)|prisons?|inmates|asset forfeiture|domestic violence|human trafficking|sex trafficking|penal code',
  },
  {
    slug: 'taxes-budget', label: 'Taxes and budget',
    description: 'State taxes and credits, the budget, and public spending.',
    billTitle: '(.* )?tax(es|ation)?( .*)?|(state )?budget|funding adjustments for state programs|state (funds|finances?)|general obligation bonds|appropriations?|fees|procurement|council on revenues|non-general funds',
    phrases: 'general excise tax|income tax|conveyance tax|property tax(es)?|tax (credits?|cuts?|relief|brackets?|rates?|revenue)|state budget|budget shortfall|council on revenues|general obligation bonds|procurement code',
  },
  {
    slug: 'elections-ethics', label: 'Elections and government ethics',
    description: 'Voting, campaign finance, lobbying, public records, and corruption.',
    billTitle: 'elections?|electoral .*|voters?|voting|voter registration|ballots?|campaign (contributions|finance|spending)|ethics|lobby(ing|ists?)|bribery|corruption|public records|sunshine law|open government|public (agency )?meetings|government records|partial public financing.*|candidates?|reapportionment|initiative|term limits',
    phrases: 'campaign (contributions?|finance|spending)|ethics commission|lobbyists?|lobbying|public corruption|bribery|voter registration|election (integrity|security|results)|office of elections|elections commission|mail-in (ballots?|voting)|sunshine law|public records|term limits|reapportionment|citizens united',
  },
  {
    slug: 'labor', label: 'Labor and workforce',
    description: 'Wages, unions, public employees, workers’ compensation, and job training.',
    billTitle: 'labor|employment|(public )?employees?|public employment cost items|collective bargaining|workers.? compensation|workforce( development)?|wages?|minimum wage|(paid )?family leave|(paid )?sick leave|employees.? retirement system|unemployment( insurance)?|apprenticeships?|unions?',
    phrases: 'minimum wage|collective bargaining|labor unions?|unite here|workers.? compensation|unemployment (insurance|benefits|rate)|paid (family|sick) leave|prevailing wages?|workforce development|public employees|hgea|union (contract|members|workers)|labor shortage',
  },
  {
    slug: 'insurance-condos', label: 'Insurance and condominiums',
    description: 'Property insurance, condominium associations, and consumer protection.',
    billTitle: '(.* )?insurance|insurers?|condominiums?|common interest communities|planned community associations|homeowners.? associations?|consumer protection|hurricane relief fund',
    phrases: 'condominiums?|condo (owners?|associations?|insurance|boards?)|property insurance|hurricane (insurance|relief fund)|homeowners.? (insurance|associations?)|insurance (premiums?|commissioner|market)|consumer protection|deceptive practices',
  },
  {
    slug: 'disaster', label: 'Wildfire and disaster recovery',
    description: 'Lahaina and Maui recovery, wildfire prevention, floods, and emergency management.',
    billTitle: 'wildfires?|disasters?( .*)?|emergency management|emergenc(y|ies)( .*)?|lahaina|hurricanes?|fire (protection|prevention|safety)|state fire marshal|flood(s|ing)?|natural hazards?|tsunami',
    phrases: 'wildfires?|lahaina (recovery|rebuild|rebuilding|fire|fires|wildfire)|maui (wildfires?|fires|recovery)|disaster (relief|recovery|declaration|preparedness)|emergency management|state fire marshal|fema',
  },
  {
    slug: 'technology', label: 'Technology and data',
    description: 'Artificial intelligence, privacy, broadband, and cybersecurity.',
    billTitle: 'artificial intelligence|technology|(consumer data )?privacy|data( .*)?|broadband|cybersecurity|digital .*|social media|hawaii technology development corporation|information technology|surveillance|deepfakes?|algorithm(s|ic .*)?|biometric .*|telecommunications?',
    phrases: 'artificial intelligence|data cent(er|re)s?|data privacy|broadband|cyber ?security|cyber ?attacks?|deepfakes?|facial recognition|social media (platforms?|companies|ban)|technology development corporation|license plate readers?|undersea cables?',
  },
  {
    slug: 'cannabis-alcohol', label: 'Cannabis, alcohol and tobacco',
    description: 'Legalization and medical cannabis, hemp, liquor licensing, and vaping.',
    billTitle: '(medical )?cannabis|marijuana|hemp|(intoxicating )?liquor( .*)?|alcohol( .*)?|tobacco( .*)?|electronic smoking devices?|vap(e|ing)|kratom|nicotine|cigarettes?|controlled substances',
    phrases: 'cannabis|marijuana|hemp|liquor (commission|licenses?)|tobacco (products?|tax)|flavored tobacco|electronic smoking devices?|e-cigarettes?|vaping|kratom',
  },
]

/** Whole-word Postgres pattern for `~*`. */
export const topicRegex = (alternatives: string): string => `\\m(${alternatives})\\M`

export const getTopic = (slug: string): Topic | undefined => TOPICS.find(t => t.slug === slug)
export const topicHref = (slug: string): string => `/topics/${slug}`
