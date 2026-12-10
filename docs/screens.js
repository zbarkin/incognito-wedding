// The list of screens in the preview, shared by the main page and the
// picker shown on each screen when it's opened on its own.
// Each entry: [link id, design file name, menu name, one-line note, phone screen?]
window.SCREEN_GROUPS = [
  ['The website', [
    ['home', 'Home', 'Home page', 'The welcome and the four online departments, then a visit band with the storefront, then the store'],
    ['aperitif', 'ShopAperitif', 'Aperitif · lookbook and shop', 'The first department: four looks for day one, the suits to buy, and the Finger Lakes guide (placeholders)'],
    ['rehearsal', 'ShopRehearsal', 'Rehearsal · lookbook and shop', 'The second department: four looks for the night before, the suits to buy, and the dress codes decoded'],
    ['wedding', 'ShopWedding', 'Wedding · three ways in', 'The third department: getting married, in the wedding, or attending'],
    ['honeymoon', 'ShopHoneymoon', 'Honeymoon · lookbook and shop', 'The fourth department: four looks for the getaway, the suits to buy, what to pack and what to wear by destination (first draft)'],
    ['wedding-couple', 'WeddingCouple', 'Wedding · I’m getting married', 'Looks for the groom, how registering works, and suits to buy'],
    ['wedding-party', 'WeddingParty', 'Wedding · I’m in the wedding', 'Join the party, the four steps, looks and roles'],
    ['wedding-guest', 'WeddingGuest', 'Wedding · I’m attending', 'Dress codes, guest looks and suits to buy'],
    ['wed-register', 'WedRegister', 'Wedding · 1 Register the wedding', 'The registration sequence in the final styling, step 1'],
    ['wed-party', 'WedParty', 'Wedding · 2 The party', 'The registration sequence in the final styling, step 2'],
    ['wed-look', 'WedLook', 'Wedding · 3 The look', 'The registration sequence in the final styling, step 3'],
    ['wed-book', 'WedBook', 'Wedding · 4 Book a visit', 'The registration sequence in the final styling, step 4'],
    ['wed-status', 'WedStatus', 'Wedding · Party status', 'The registration sequence in the final styling, the party page after booking'],
    ['wed-join', 'WedJoin', 'Wedding · Join a party', 'A groomsman finds the party by code, says which one he is, and gets his own list'],
    ['wed-measure', 'WedMeasure', 'Wedding · Your measurements', 'Ten measurements entered at home, with an animated how-to behind every How? button'],
    ['item', 'Item', 'Shop · one suit (its own page)', 'Each suit has its own page at Item.dc.html?item=<handle>; the same view opens as an inlay from any suit link'],
    ['deals', 'Deals', 'Shop our deals', 'Sale suits and dinner jackets, from docs/shop/deals.json'],
    ['site-map', 'SiteMap', 'Site map', 'Every page on the site, by wedding, prom, the shop, the store and custom'],
    ['order-status', 'OrderStatus', 'Order status · sign in and track', 'Sign in with a code, Google or Apple, then see orders, what is paid and owed, pickup or shipping, and coming visits (shows a sample until sign-in is connected)'],
    ['visit-us', 'VisitUs', 'Visit us · the shop in person', 'Our story, a timeline, the hours and a map, what to expect on a visit, and a short film of the shop floor (story and timeline are a first draft)'],
    ['visit', 'Visit', 'Book a visit (final styling)', 'The general booking page: every kind of visit, live times'],
    ['svc-rental', 'ServiceRental', 'In the store · Tux and suit rental', 'Service page linked from the home page list'],
    ['svc-suits', 'ServiceSuits', 'In the store · Suits to buy', 'Service page linked from the home page list'],
    ['svc-alterations', 'ServiceAlterations', 'In the store · Fittings and alterations', 'Service page linked from the home page list'],
    ['svc-private', 'ServicePrivate', 'In the store · Private and custom appointments', 'Service page linked from the home page list'],
    ['home-split', 'HomeSplit', 'Home page · side by side (earlier)', 'The earlier layout: store and online shop as two halves']
  ]],
  ['For the client', [
    ['present', 'Present', 'Style options · presentation', 'Walk through each style path, or compare them side by side']
  ]],
  ['Silver Birch path', [
    ['birch-party', 'BirchParty', 'Silver Birch · the party', 'Step 2'],
    ['birch-look', 'BirchLook', 'Silver Birch · the look', 'Step 3'],
    ['birch-book', 'BirchBook', 'Silver Birch · book a visit', 'Step 4'],
    ['birch-status', 'BirchStatus', 'Silver Birch · party status', 'The groom’s view'],
    ['birch-member', 'BirchMember', 'Silver Birch · groomsman', 'Phone', true]
  ]],
  ['Tuxedo Park path', [
    ['park-party', 'ParkParty', 'Tuxedo Park · the party', 'Step 2'],
    ['park-look', 'ParkLook', 'Tuxedo Park · the look', 'Step 3'],
    ['park-book', 'ParkBook', 'Tuxedo Park · book a visit', 'Step 4'],
    ['park-status', 'ParkStatus', 'Tuxedo Park · party status', 'The groom’s view'],
    ['park-member', 'ParkMember', 'Tuxedo Park · groomsman', 'Phone', true]
  ]],
  ['Style options · sign-up step 1', [
    ['kodak', 'Main', 'Kodak', 'Charcoal, brass and brushed aluminum, with a Rochester feel'],
    ['silver-birch', 'SilverBirchSignup', 'Silver Birch', 'Black, silver and ivory, with Cesso for titles'],
    ['tuxedo-park-green', 'TuxedoParkSignup', 'Tuxedo Park · green', 'Bottle-green walls, engraved stationery and gilt'],
    ['tuxedo-park-burgundy', 'TuxedoParkBurgundySignup', 'Tuxedo Park · burgundy', 'The Tuxedo Park burgundy set'],
    ['kodak-kit', 'KodakKit', 'Kodak component kit · first pass', 'The first, more playful take; the screens now use a sleeker version']
  ]],
  ['Prom', [
    ['prom-kodak', 'PromKodak', 'Prom · Kodak, the squad', 'Prom crew sign-up in the Kodak style: a 1970s city detective, armed with a camera'],
    ['prom-silver-birch', 'PromBirch', 'Prom · Silver Birch, the agent', 'Prom crew sign-up in the Silver Birch style: a secret-agent mission briefing'],
    ['prom-silver-birch-miami', 'PromBirchMiami', 'Prom Night', 'The prom sign-up: neon pink, purple and turquoise, with crews, rides and the mission'],
    ['prom-look', 'PromLook', 'Prom Night · The look', 'Nine looks with filters, and Create your own; the driver’s pick is the crew’s look'],
    ['prom-join', 'PromJoin', 'Prom Night · Join a crew', 'Riders enter their crew code, see the crew and take a seat'],
    ['prom-tuxedo-park', 'PromPark', 'Prom · Tuxedo Park, the detective', 'Prom crew sign-up in the Tuxedo Park style: a Victorian consulting detective'],
    ['prom-look-kodak', 'PromStyleKodak', 'Prom look · Kodak', 'Browse the inventory and pick the look, matched to your date'],
    ['prom-look-silver-birch', 'PromStyleBirch', 'Prom look · Silver Birch', 'Choose your cover: the inventory as an agent’s wardrobe'],
    ['prom-look-tuxedo-park', 'PromStylePark', 'Prom look · Tuxedo Park', 'Examine the wardrobe: the inventory as a case'],
    ['prom-measure-kodak', 'PromMeasureKodak', 'Prom measurements · Kodak', 'Online measurements with a how-to for each'],
    ['prom-measure-silver-birch', 'PromMeasureBirch', 'Prom measurements · Silver Birch', 'File your intel: online measurements'],
    ['prom-measure-tuxedo-park', 'PromMeasurePark', 'Prom measurements · Tuxedo Park', 'Gather the evidence: online measurements'],
    ['suit-up-kodak', 'PromGameKodak', 'Suit Up game · Kodak', 'Minigame: dress the form in the right order against the clock'],
    ['suit-up-silver-birch', 'PromGameBirch', 'Suit Up game · Silver Birch', 'Minigame: the mission version'],
    ['prom-game-miami', 'PromGameMiami', 'Suit Up game · Prom Night', 'Suit Up in neon pink and turquoise, scores count for your crew'],
    ['suit-up-tuxedo-park', 'PromGamePark', 'Suit Up game · Tuxedo Park', 'Minigame: the case-file version'],
    ['suit-up-art', 'SuitUpArt', 'Suit Up art test', 'Your drawings in each style, next to the current game art']
  ]],
  ['Style details', [
    ['silver-birch-details', 'SilverBirch', 'Silver Birch · detail components', 'The small parts of the Silver Birch style'],
    ['tuxedo-park-green-details', 'TuxedoPark', 'Tuxedo Park green · detail components', 'The small parts of Tuxedo Park, green'],
    ['tuxedo-park-burgundy-details', 'TuxedoParkBurgundy', 'Tuxedo Park burgundy · detail components', 'The small parts of Tuxedo Park, burgundy']
  ]],
  ['Register the wedding party (Kodak style)', [
    ['step-1', 'Main', '1 · The wedding', 'Sign-up step 1: names, date and venue'],
    ['step-2', 'Party', '2 · The party', 'Sign-up step 2: who needs a tux or suit'],
    ['step-3', 'Look', '3 · The look', 'Sign-up step 3: tuxedo or suit, color and details'],
    ['step-4', 'Book', '4 · Book a visit', 'Sign-up step 4: pick a time to come in']
  ]],
  ['Track the party', [
    ['status', 'Status', 'Party status · groom’s view', 'Where the whole party stands, three weeks after sign-up'],
    ['groomsman', 'Member', 'Groomsman’s page · phone', 'What a groomsman sees from his invite link', 1],
    ['measurements', 'Measure', 'Measurements form · phone', 'Entering measurements, with a how-to behind every How? link', 1],
    ['walkthrough', 'Guide', 'Measuring walkthrough · phone', 'One measurement at a time, with an animation for each', 1]
  ]],
  ['How to measure', [
    ['animations', 'Library', 'All 10 measuring animations', 'Every how-to-measure animation on one page']
  ]],
  ['Staff', [
    ['staff-today', 'StaffToday', 'Today', 'The day at a glance: appointments, to-dos before close, replies'],
    ['staff-parties', 'Parties', 'All parties', 'The staff board: every wedding and what needs attention'],
    ['staff-party', 'PartyAdmin', 'Assess one party', 'One wedding in detail, with automatic measurement checks and messages'],
    ['staff-appointments', 'StaffAppointments', 'Appointments', 'The week’s calendar, with check-in and reminders'],
    ['staff-orders', 'StaffOrders', 'Orders', 'Rental warehouse orders, from waiting on the party to checked in'],
    ['staff-pickups', 'StaffPickups', 'Pickups & returns', 'The counter: hand-offs with a checklist, returns with condition check-in'],
    ['staff-customers', 'StaffCustomers', 'Customers', 'Everyone who’s rented or bought, with sizes and history'],
    ['staff-social', 'StaffSocial', 'Tagged photos', 'Approve the Instagram posts that tag the shop before they show on the site'],
    ['staff-crew-names', 'StaffCrewNames', 'Crew names', 'Approve or reject the names prom crews type themselves'],
  ]],
  ['Shop', [
    ['shop-online', 'ShopOnline', 'The online shop · front page', 'The shop’s own front page, laid out as the wedding weekend from top to bottom: Aperitif, Rehearsal, Wedding and Honeymoon, each in its own colours with four suits, then how ordering works'],
    ['shop', 'Shop', 'The shop', 'Every suit and dinner jacket to buy, in the final styling: print cards on cream, product pages and the cart (checkout not connected yet)'],
    ['shop-kodak', 'ShopKodak', 'The shop · Kodak', 'The legacy Kodak shop, on a retro chrome stand'],
    ['shop-silver-birch', 'ShopBirch', 'The shop · Silver Birch', 'The collection on a modern faceted mannequin'],
    ['shop-tuxedo-park', 'ShopPark', 'The shop · Tuxedo Park', 'The wardrobe on a classic wooden dress form']
  ]]
];
