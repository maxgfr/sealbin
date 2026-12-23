import type { Paste } from "../codec";

/**
 * Links made by sealbin before its December 2026 dependency updates, as people still keep them.
 * Every version must open them: a paste is only stored in its link, so one that no longer opens
 * is lost.
 */
export const STORED_PASTE: Paste = {
  v: 1,
  title: "Recovery notes",
  lang: "markdown",
  filename: "notes.md",
  expiresAt: null,
  burn: false,
  content: "# Hello\n\nh\u00e9llo \u{1f30d}, made by sealbin with format v2.\n",
};

export const STORED_LINK = [
  "AlcTWE7y3v9kM0Tur8dj-aWXJABvOswPhi5yPaqh2k4CAFBRQgIxAYAZaBoiJZAdBO1s8HgxtBMIKLlj",
  "QBceu990LpBMBLnfAN55n7WOC7HSMlWA_RJ6AKJHjwy3tRlTAY97zQ2Tv8Diql8ymWpvaVAhUfKnSK2V",
  "-oxeO8wy3OymgNxWrsLLaFT58k-HrnL1ySNR5_1NhztXmMW_aqofi52rKxR0NzRcbo8fKKLiikoPqgma",
  "aJMVnMK55tV4D5xIUhPDqireMbfOA7PV6GMXmb3ILJb_LsIIezqOTHZC006rcqyIdw",
].join("");

export const STORED_PASSWORD_LINK = {
  password: "correct horse battery staple",
  payload: [
    "gzd6f7JzDUwd6pDqQ6FT5u6balR2t5YykeFFSUMOQEoCAcazv4k-ag1CuFX5GHzKXDBQUUICMQG0GxTR",
    "mCNpZAvcm9er8RNXDjN-cBZnlgLFFKHdGBoHi_ZZeTIqMmWq22-3A2x63TIZ4LjshswmEVJRLE_VwlSn",
    "KcPWPBN7eigYoJAMl8FrFhO2zDecFEeOXQVN8MHAJIQ8s9PWHV8VlulVVdGXiM5-4LgalcZDwiCUtw7f",
    "bofHTKyzEFVkf49CwaMr5oUb7oLIS9UQULALXwvsi8VvJPPjXsYfvHH0Lv1BDss3hMUhJpyaj5fOxutv",
    "8WSTDVU",
  ].join(""),
};
