// ============================================================
// The words of the step-by-step booking (flow.ts), in English, Malayalam
// and Hindi. List titles are at most 24 characters and the button that
// opens a list 20 (Meta's limits; checked in flow.test.ts). A business's
// own word for its staff ("Stylist") is used as it is in every language;
// only "Doctor" is translated.
// ============================================================

import { zonedInstant } from "@/lib/booking/slots";
import { dayLabel, dayLabelMl } from "./booking";
import type { Lang } from "./buttons";

export function staffWord(lang: Lang, staff: string): string {
  if (staff !== "Doctor" || lang === "en") return staff;
  return lang === "ml" ? "ഡോക്ടർ" : "डॉक्टर";
}

/** "Friday, 18 December" in the customer's language. */
export function fullDay(day: string, tz: string, lang: Lang): string {
  if (lang === "ml") return dayLabelMl(day, tz);
  if (lang === "en") return dayLabel(day, tz);
  return new Intl.DateTimeFormat("hi-IN", { timeZone: tz, weekday: "long", day: "numeric", month: "long" }).format(zonedInstant(day, 12 * 60, tz));
}

const en = {
  label: { service: "Service", branch: "Branch", date: "Date", time: "Time", name: "Name", note: "Reason", was: "Was" },

  askService: "Which service would you like?",
  askBranch: "Which branch suits you?",
  askDoctor: (w: string) => `Which ${w.toLowerCase()} would you like to see?`,
  askDate: "Which date works for you?",
  askTime: "Which time works for you?",
  timeVaries: (n: number) => `⏱️ Please note, your time may move by up to ${n} minutes either way, depending on the day's schedule.`,
  askName: "What name should I book it under?",
  askNote: "What's the reason for your visit? A few words is enough, or tap Skip.",
  skip: "Skip",
  period: { morning: "Morning", afternoon: "Afternoon", evening: "Evening" },
  askWhich: "Which appointment would you like to change?",

  chooseService: "Choose a service",
  chooseBranch: "Choose a branch",
  chooseDoctor: (w: string) => `Choose a ${w.toLowerCase()}`,
  chooseDate: "Choose a date",
  chooseOne: "Choose one",

  anyDoctor: (w: string) => `Any ${w.toLowerCase()}`,
  soonest: "Earliest available",
  changeDoctor: (w: string) => `Change ${w.toLowerCase()}`,
  changeDate: "Change date",
  moreDates: "More dates",
  firstDates: "Earlier dates",
  moreTimes: "Later times",
  firstTimes: "Earlier times",
  more: "More",
  back: "Back to the start",
  others: "Other options",

  today: "Today",
  tomorrow: "Tomorrow",
  minutes: (n: number) => `About ${n} min`,
  doctors: (n: number, w: string) => `${n} ${w.toLowerCase()}${n === 1 ? "" : "s"} available`,
  nextFree: (d: string) => `Next free: ${d}`,
  freeTimes: (n: number) => `${n} free time${n === 1 ? "" : "s"}`,

  check: "Please check your appointment:",
  shallBook: "Shall I book it?",
  shallMove: "Shall I move it?",
  booked: (s: string, when: string, d?: string) => `Booked ✅ ${s}${d ? ` with ${d}` : ""} – ${when}.`,
  moved: (when: string, d?: string) => `Done ✅ Your appointment is now on ${when}${d ? ` with ${d}` : ""}.`,
  already: "You already have this appointment, so I haven't booked it again.",
  notBooked: "No problem, I haven't booked anything.",
  kept: "No problem, your appointment stays as it is.",
  gone: "That appointment can't be changed any more.",
  noneBooked: "You don't have any upcoming appointments.",
  anythingElse: "Anything else I can help with?",
  whatNext: "What would you like to do?",
  goodbye: "Thank you! Message us any time. Have a great day! 😊",

  past: (d: string) => `${d} has already passed.`,
  tooFar: (last: string) => `We take bookings only up to ${last}.`,
  closed: (d: string, holiday: boolean) => `We're closed on ${d}${holiday ? " (holiday)" : ""}.`,
  dayFull: (d: string) => `There are no free times on ${d}.`,
  timeTaken: (time: string, d: string) => `${time} isn't available on ${d}.`,
  noneAfter: (time: string) => `Nothing is free from ${time} on.`,
  doctorFull: (d: string, n: number) => `${d} has no free dates in the next ${n} days.`,
  branchFull: (b: string, n: number) => `${b} has no free dates in the next ${n} days.`,
  notOffered: (d: string, s: string) => `${d} doesn't do ${s}.`,
  noTimes: (s: string, n: number) => `Sorry, there are no free times for ${s} in the next ${n} days.`,
};

export const FLOW_TEXT: Record<Lang, typeof en> = {
  en,
  ml: {
    label: { service: "സേവനം", branch: "ബ്രാഞ്ച്", date: "തീയതി", time: "സമയം", name: "പേര്", note: "കാരണം", was: "മുമ്പ്" },

    askService: "ഏത് സേവനമാണ് വേണ്ടത്?",
    askBranch: "ഏത് ബ്രാഞ്ചാണ് സൗകര്യം?",
    askDoctor: (w) => (w === "Doctor" ? "ഏത് ഡോക്ടറെയാണ് കാണേണ്ടത്?" : `ഏത് ${w} വേണം?`),
    askDate: "ഏത് തീയതിയാണ് സൗകര്യം?",
    askTime: "ഏത് സമയമാണ് സൗകര്യം?",
    timeVaries: (n) => `⏱️ ശ്രദ്ധിക്കുക, അന്നത്തെ തിരക്കനുസരിച്ച് സമയം ${n} മിനിറ്റ് വരെ മുന്നോട്ടോ പിന്നോട്ടോ മാറാം.`,
    askName: "ആരുടെ പേരിലാണ് ബുക്ക് ചെയ്യേണ്ടത്?",
    askNote: "എന്താണ് വരുന്നതിന്റെ കാരണം? ചുരുക്കി പറഞ്ഞാൽ മതി, അല്ലെങ്കിൽ ഒഴിവാക്കുക അമർത്തുക.",
    skip: "ഒഴിവാക്കുക",
    period: { morning: "രാവിലെ", afternoon: "ഉച്ചയ്ക്ക്", evening: "വൈകുന്നേരം" },
    askWhich: "ഏത് അപ്പോയിന്റ്മെന്റാണ് മാറ്റേണ്ടത്?",

    chooseService: "സേവനങ്ങൾ കാണൂ",
    chooseBranch: "ബ്രാഞ്ചുകൾ കാണൂ",
    chooseDoctor: (w) => (w === "Doctor" ? "ഡോക്ടർമാരെ കാണൂ" : "തിരഞ്ഞെടുക്കൂ"),
    chooseDate: "തീയതികൾ കാണൂ",
    chooseOne: "തിരഞ്ഞെടുക്കൂ",

    anyDoctor: (w) => `ഏത് ${staffWord("ml", w)} ആയാലും`,
    soonest: "ഏറ്റവും അടുത്ത സമയം",
    changeDoctor: (w) => `${staffWord("ml", w)} മാറ്റണം`,
    changeDate: "തീയതി മാറ്റണം",
    moreDates: "കൂടുതൽ തീയതികൾ",
    firstDates: "ആദ്യ തീയതികൾ",
    moreTimes: "പിന്നീടുള്ള സമയം",
    firstTimes: "നേരത്തെയുള്ള സമയം",
    more: "കൂടുതൽ",
    back: "ആദ്യം മുതൽ",
    others: "മറ്റ് ഓപ്ഷനുകൾ",

    today: "ഇന്ന്",
    tomorrow: "നാളെ",
    minutes: (n) => `ഏകദേശം ${n} മിനിറ്റ്`,
    doctors: (n, w) => `${n} ${staffWord("ml", w)} ലഭ്യമാണ്`,
    nextFree: (d) => `അടുത്ത ഒഴിവ്: ${d}`,
    freeTimes: (n) => `${n} ഒഴിവ്`,

    check: "ദയവായി നിങ്ങളുടെ അപ്പോയിന്റ്മെന്റ് പരിശോധിക്കുക:",
    shallBook: "ഇത് ബുക്ക് ചെയ്യട്ടേ?",
    shallMove: "ഈ സമയത്തേക്ക് മാറ്റട്ടേ?",
    booked: (s, when, d) => `ബുക്ക് ചെയ്തു ✅ ${s}${d ? `, ${d}` : ""} – ${when}.`,
    moved: (when, d) => `മാറ്റിയിട്ടുണ്ട് ✅ പുതിയ സമയം ${when}${d ? ` (${d})` : ""}.`,
    already: "ഈ അപ്പോയിന്റ്മെന്റ് നേരത്തെ തന്നെ ബുക്ക് ചെയ്തിട്ടുണ്ട്.",
    notBooked: "ശരി, ഒന്നും ബുക്ക് ചെയ്തിട്ടില്ല.",
    kept: "ശരി, അപ്പോയിന്റ്മെന്റിൽ മാറ്റമൊന്നുമില്ല.",
    gone: "ആ അപ്പോയിന്റ്മെന്റ് ഇനി മാറ്റാൻ കഴിയില്ല.",
    noneBooked: "നിങ്ങൾക്ക് വരാനിരിക്കുന്ന അപ്പോയിന്റ്മെന്റുകൾ ഒന്നുമില്ല.",
    anythingElse: "മറ്റെന്തെങ്കിലും സഹായം വേണോ?",
    whatNext: "എന്താണ് ചെയ്യേണ്ടത്?",
    goodbye: "നന്ദി! എപ്പോൾ വേണമെങ്കിലും മെസേജ് അയയ്ക്കാം. നല്ലൊരു ദിവസം ആശംസിക്കുന്നു! 😊",

    past: (d) => `${d} കഴിഞ്ഞുപോയി.`,
    tooFar: (last) => `${last} വരെയുള്ള ബുക്കിംഗ് മാത്രമേ ഇപ്പോൾ എടുക്കുന്നുള്ളൂ.`,
    closed: (d, holiday) => `${d} ഞങ്ങൾക്ക് അവധിയാണ്${holiday ? " (ഹോളിഡേ)" : ""}.`,
    dayFull: (d) => `${d} ഒഴിവുള്ള സമയമില്ല.`,
    timeTaken: (time, d) => `${d} ${time} ലഭ്യമല്ല.`,
    noneAfter: (time) => `${time} മുതൽ ഒഴിവില്ല.`,
    doctorFull: (d, n) => `അടുത്ത ${n} ദിവസത്തേക്ക് ${d} ലഭ്യമല്ല.`,
    branchFull: (b, n) => `അടുത്ത ${n} ദിവസത്തേക്ക് ${b} ബ്രാഞ്ചിൽ ഒഴിവില്ല.`,
    notOffered: (d, s) => `${d} ${s} ചെയ്യുന്നില്ല.`,
    noTimes: (s, n) => `ക്ഷമിക്കണം, അടുത്ത ${n} ദിവസത്തേക്ക് ${s} ഒഴിവില്ല.`,
  },
  hi: {
    label: { service: "सेवा", branch: "ब्रांच", date: "तारीख", time: "समय", name: "नाम", note: "कारण", was: "पहले" },

    askService: "आपको कौन सी सेवा चाहिए?",
    askBranch: "कौन सी ब्रांच ठीक रहेगी?",
    askDoctor: (w) => `आप किस ${staffWord("hi", w)} से मिलना चाहेंगे?`,
    askDate: "कौन सी तारीख ठीक रहेगी?",
    askTime: "कौन सा समय ठीक रहेगा?",
    timeVaries: (n) => `⏱️ कृपया ध्यान दें, दिन के शेड्यूल के अनुसार समय ${n} मिनट तक आगे-पीछे हो सकता है।`,
    askName: "किस नाम से बुक करूँ?",
    askNote: "आने का कारण क्या है? कुछ शब्दों में बताएँ, या छोड़ें दबाएँ।",
    skip: "छोड़ें",
    period: { morning: "सुबह", afternoon: "दोपहर", evening: "शाम" },
    askWhich: "कौन सी अपॉइंटमेंट बदलनी है?",

    chooseService: "सेवा चुनें",
    chooseBranch: "ब्रांच चुनें",
    chooseDoctor: (w) => `${staffWord("hi", w)} चुनें`,
    chooseDate: "तारीख चुनें",
    chooseOne: "एक चुनें",

    anyDoctor: (w) => `कोई भी ${staffWord("hi", w)}`,
    soonest: "सबसे पहला समय",
    changeDoctor: (w) => `${staffWord("hi", w)} बदलें`,
    changeDate: "तारीख बदलें",
    moreDates: "और तारीखें",
    firstDates: "पहले की तारीखें",
    moreTimes: "बाद के समय",
    firstTimes: "पहले के समय",
    more: "और देखें",
    back: "शुरू से",
    others: "अन्य विकल्प",

    today: "आज",
    tomorrow: "कल",
    minutes: (n) => `लगभग ${n} मिनट`,
    doctors: (n, w) => `${n} ${staffWord("hi", w)} उपलब्ध`,
    nextFree: (d) => `अगला खाली दिन: ${d}`,
    freeTimes: (n) => `${n} समय खाली`,

    check: "कृपया अपनी अपॉइंटमेंट जाँच लें:",
    shallBook: "क्या मैं इसे बुक करूँ?",
    shallMove: "क्या मैं इसे बदल दूँ?",
    booked: (s, when, d) => `बुक हो गया ✅ ${s}${d ? `, ${d}` : ""} – ${when}.`,
    moved: (when, d) => `बदल दिया ✅ आपका नया समय ${when}${d ? ` (${d})` : ""}.`,
    already: "यह अपॉइंटमेंट पहले से बुक है।",
    notBooked: "ठीक है, मैंने कुछ भी बुक नहीं किया।",
    kept: "ठीक है, आपकी अपॉइंटमेंट वैसी ही है।",
    gone: "वह अपॉइंटमेंट अब बदली नहीं जा सकती।",
    noneBooked: "आपकी कोई आने वाली अपॉइंटमेंट नहीं है।",
    anythingElse: "और कुछ मदद चाहिए?",
    whatNext: "आप क्या करना चाहेंगे?",
    goodbye: "धन्यवाद! कभी भी मैसेज करें। आपका दिन शुभ हो! 😊",

    past: (d) => `${d} बीत चुका है।`,
    tooFar: (last) => `अभी हम ${last} तक की ही बुकिंग लेते हैं।`,
    closed: (d, holiday) => `${d} को हम बंद हैं${holiday ? " (छुट्टी)" : ""}।`,
    dayFull: (d) => `${d} को कोई समय खाली नहीं है।`,
    timeTaken: (time, d) => `${d} को ${time} उपलब्ध नहीं है।`,
    noneAfter: (time) => `${time} के बाद कोई समय खाली नहीं है।`,
    doctorFull: (d, n) => `अगले ${n} दिनों में ${d} उपलब्ध नहीं हैं।`,
    branchFull: (b, n) => `अगले ${n} दिनों में ${b} ब्रांच में कोई समय खाली नहीं है।`,
    notOffered: (d, s) => `${d} ${s} नहीं करते हैं।`,
    noTimes: (s, n) => `माफ़ कीजिए, अगले ${n} दिनों में ${s} के लिए कोई समय खाली नहीं है।`,
  },
};
