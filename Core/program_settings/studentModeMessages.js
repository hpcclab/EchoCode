// What EchoCode says when Student mode turns a request away. Each message names the
// mode and gives the student something they can do next.
module.exports = {
  CHAT_LOCKED:
    "The tutor chat is turned off in Student mode, so I can't answer that. " +
    "To dictate your own code, press Control Alt Shift C.",
  AI_ASSISTANT_LOCKED:
    "Voice commands can't open AI assistants in Student mode. " +
    "To dictate your own code, press Control Alt Shift C.",
};
