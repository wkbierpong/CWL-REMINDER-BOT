function cleanDiscordName(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (/^<@!?\d+>$/.test(text)) return "";
  if (/^\d{16,22}$/.test(text)) return "";
  return text.replace(/^@/, "");
}

function accountLabel(member) {
  const name = member.playerName || "Onbekende speler";
  const tag = member.playerTag ? ` (${member.playerTag})` : "";
  const townHall = member.townHall ? ` - TH${member.townHall}` : "";
  return `- ${name}${tag}${townHall}`;
}

function membersFromTarget(target) {
  return Array.isArray(target?.members) ? target.members : [target];
}

function buildReminderMessage(template, target, user) {
  const members = membersFromTarget(target);
  const member = target?.primaryMember || members[0] || {};
  const accountList = members.map(accountLabel).join("\n");
  const username =
    cleanDiscordName(member.discord) ||
    user?.globalName ||
    user?.username ||
    member.playerName ||
    "clangenoot";

  let message = template
    .replaceAll("[Username]", username)
    .replaceAll("[PlayerName]", member.playerName || username)
    .replaceAll("[PlayerTag]", member.playerTag || "")
    .replaceAll("[Accounts]", accountList)
    .replaceAll("[AccountList]", accountList)
    .replaceAll("[AccountCount]", String(members.length));

  if (!template.includes("[Accounts]") && !template.includes("[AccountList]")) {
    const heading =
      members.length === 1
        ? "Het gaat om dit account:"
        : "Het gaat om deze accounts:";
    message += `\n\n${heading}\n${accountList}`;
  }

  return message;
}

module.exports = {
  buildReminderMessage
};
