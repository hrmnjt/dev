// Written by hex-settings.ts in the dev repository; edit it there.
// Hex refuses a config that is linked in from outside ~/.config/hex, so
// `hex-settings.ts apply` copies this file instead of Stow linking it.
export default {
  transformations: {
    "journal-time": {
      name: "Journal time",
      description: "Start the dictation with the time, as in 14:32 text",
      transform: (text: string) => {
        const now = new Date();
        const pad = (value: number) => String(value).padStart(2, "0");
        return `${pad(now.getHours())}:${pad(now.getMinutes())} ${text}`;
      },
    },
  },
};
