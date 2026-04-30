const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  MessageFlags,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder
} = require("discord.js");
const crypto = require("crypto");
const config = require("./config");
const {
  applyMemberMapping,
  parseMemberMappingWorkbook,
  parseMissingMembersWorkbook
} = require("./parseMissingMembers");
const { buildReminderMessage } = require("./reminderMessage");
const { registerCommands } = require("./register-commands");

const dashboardRuns = new Map();
const RUN_TTL_MS = 60 * 60 * 1000;
const EXCLUDE_PAGE_SIZE = 25;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hasAllowedRole(interaction) {
  if (!interaction.guild || !interaction.member) return false;

  const rawRoles = interaction.member.roles;
  const memberRoleIds = Array.isArray(rawRoles) ? rawRoles : [...rawRoles.cache.keys()];

  if (config.allowedRoleIds.length > 0) {
    const allowedIds = new Set(config.allowedRoleIds);
    if (memberRoleIds.some((roleId) => allowedIds.has(roleId))) return true;
  }

  if (config.allowedRoleNames.length > 0) {
    return memberRoleIds.some((roleId) => {
      const role = interaction.guild.roles.cache.get(roleId);
      return role && config.allowedRoleNames.includes(role.name.toLowerCase());
    });
  }

  return false;
}

async function downloadAttachment(attachment) {
  const filename = attachment.name || "";
  if (!filename.toLowerCase().endsWith(".xlsx")) {
    throw new Error("Upload een Excel-bestand met .xlsx als extensie.");
  }

  const response = await fetch(attachment.url);
  if (!response.ok) {
    throw new Error(`Ik kon het Excel-bestand niet downloaden (${response.status}).`);
  }

  return Buffer.from(await response.arrayBuffer());
}

function normalizeTownHall(value) {
  const match = String(value || "").match(/\d+/);
  return match ? String(Number.parseInt(match[0], 10)) : "";
}

function formatTownHall(member) {
  const townHall = normalizeTownHall(member.townHall);
  return townHall ? ` TH${townHall}` : "";
}

function getMemberKey(member) {
  if (member.normalizedPlayerTag) return `tag:${member.normalizedPlayerTag}`;
  return `row:${member.rowNumber}`;
}

function formatMember(member) {
  const name = member.playerName || "Onbekende speler";
  const tag = member.playerTag ? ` (${member.playerTag})` : "";
  const th = formatTownHall(member);
  const clan = member.clan ? ` - ${member.clan}` : "";
  const discord = member.discordId ? `<@${member.discordId}>` : member.discord || "geen Discord ID";
  const source = member.discordSource ? ` [${member.discordSource}]` : "";
  const issue = member.mappingIssue ? ` | ${member.mappingIssue}` : "";
  return `${name}${tag}${th}${clan} -> ${discord}${source}${issue}`;
}

function formatPlayerRef(member) {
  const name = member.playerName || "onbekende speler";
  const tag = member.playerTag ? ` (${member.playerTag})` : "";
  return `${name}${tag}${formatTownHall(member)}`;
}

function formatGroup(group) {
  const accounts = group.members.map(formatPlayerRef).join(", ");
  return `<@${group.discordId}> -> ${accounts}`;
}

function formatResultTarget(result) {
  if (result.group) return formatGroup(result.group);
  return formatMember(result.member);
}

function availableTownHalls(parsed) {
  const values = new Set();
  for (const member of parsed.members) {
    const townHall = normalizeTownHall(member.townHall);
    if (townHall) values.add(townHall);
  }

  return [...values].sort((a, b) => Number(b) - Number(a));
}

function selectedTownHallLabel(run) {
  if (!run.filters.selectedTownHalls) return "Alle TH's";
  return [...run.filters.selectedTownHalls].sort((a, b) => Number(b) - Number(a)).map((th) => `TH${th}`).join(", ");
}

function matchesTownHallFilter(member, filters) {
  if (!filters.selectedTownHalls) return true;
  return filters.selectedTownHalls.has(normalizeTownHall(member.townHall));
}

function classifyMembers(run) {
  const thFilteredResults = [];
  const excludedResults = [];
  const eligibleMembers = [];

  for (const member of run.parsed.members) {
    if (!matchesTownHallFilter(member, run.filters)) {
      thFilteredResults.push({
        member,
        reason: `${formatTownHall(member).trim() || "Onbekende TH"} is niet geselecteerd.`
      });
      continue;
    }

    if (run.filters.excludedKeys.has(getMemberKey(member))) {
      excludedResults.push({
        member,
        reason: "Handmatig overgeslagen in het dashboard."
      });
      continue;
    }

    eligibleMembers.push(member);
  }

  return {
    eligibleMembers,
    excludedResults,
    thFilteredResults
  };
}

function getSendPlan(run) {
  const { eligibleMembers, excludedResults, thFilteredResults } = classifyMembers(run);
  const groupsByDiscordId = new Map();
  const groups = [];
  const withoutIdResults = [];
  const bundledResults = [];

  for (const member of eligibleMembers) {
    if (!member.discordId) {
      withoutIdResults.push({ member, reason: "Geen Discord User ID gevonden." });
      continue;
    }

    const existingGroup = groupsByDiscordId.get(member.discordId);
    if (existingGroup) {
      existingGroup.members.push(member);
      bundledResults.push({
        member,
        group: existingGroup,
        reason: `Gebundeld in dezelfde DM als ${formatPlayerRef(existingGroup.primaryMember)}.`
      });
      continue;
    }

    const group = {
      discordId: member.discordId,
      primaryMember: member,
      members: [member]
    };
    groupsByDiscordId.set(member.discordId, group);
    groups.push(group);
  }

  const membersToSend = groups.slice(0, run.settings.maxDmsPerRun);
  const cappedResults = groups.slice(run.settings.maxDmsPerRun).map((group) => ({
    group,
    reason: `Niet verstuurd door max ${run.settings.maxDmsPerRun} DM's voor deze run.`
  }));

  return {
    groups,
    membersToSend,
    withoutIdResults,
    bundledResults,
    excludedResults,
    thFilteredResults,
    cappedResults
  };
}

function buildReport(run, dryRun = run.status !== "completed") {
  const plan = getSendPlan(run);
  const lines = [];
  lines.push("CWL reminder rapport");
  lines.push(`Modus: ${dryRun ? "dashboard, nog geen DM's verstuurd" : "DM's verstuurd"}`);
  lines.push(`Tabblad: ${run.parsed.sheetName}`);
  lines.push(`Aantal regels in Missing members: ${run.parsed.members.length}`);
  lines.push(`Geselecteerde TH's: ${selectedTownHallLabel(run)}`);
  lines.push(`Max DM's voor deze run: ${run.settings.maxDmsPerRun}`);
  lines.push(`Pauze tussen DM's: ${(run.settings.dmDelayMs / 1000).toFixed(1)} seconden`);
  if (run.mappingUsed) {
    lines.push(`Ledenbestand gebruikt: ja (${run.parsed.mapping.totalRows} bruikbare Discord-koppelingen)`);
    lines.push(`Dubbele spelernamen in ledenbestand genegeerd: ${run.parsed.mapping.duplicateNameCount}`);
  } else {
    lines.push("Ledenbestand gebruikt: nee");
  }
  lines.push("");

  if (dryRun) {
    lines.push(`Unieke Discord IDs gevonden: ${plan.groups.length}`);
    lines.push(`Krijgen een DM binnen deze run: ${plan.membersToSend.length}`);
    lines.push(`Accounts gebundeld in bestaande DM's: ${plan.bundledResults.length}`);
    lines.push(`Handmatig overgeslagen: ${plan.excludedResults.length}`);
    lines.push(`Overgeslagen door TH-filter: ${plan.thFilteredResults.length}`);
    lines.push(`Geen Discord User ID gevonden: ${plan.withoutIdResults.length}`);
    lines.push(`Boven ingestelde max: ${plan.cappedResults.length}`);
    lines.push("");
    lines.push("Zouden een DM krijgen:");
    lines.push(...plan.membersToSend.map(formatGroup));

    if (plan.bundledResults.length > 0) {
      lines.push("");
      lines.push("Extra accounts in dezelfde DM:");
      lines.push(...plan.bundledResults.map((result) => `${formatMember(result.member)} | ${result.reason}`));
    }

    appendSkippedSections(lines, plan);
  } else {
    const sent = run.sendResults?.sent || [];
    const failed = run.sendResults?.failed || [];
    const skipped = run.sendResults?.skipped || [];

    lines.push(`Verzonden: ${sent.length}`);
    lines.push(`Mislukt: ${failed.length}`);
    lines.push(`Overgeslagen: ${skipped.length}`);
    lines.push("");

    if (sent.length > 0) {
      lines.push("Verzonden:");
      lines.push(...sent.map(formatResultTarget));
      lines.push("");
    }

    if (failed.length > 0) {
      lines.push("Mislukt:");
      lines.push(...failed.map((result) => `${formatResultTarget(result)} | ${result.reason}`));
      lines.push("");
    }

    if (skipped.length > 0) {
      lines.push("Overgeslagen:");
      lines.push(...skipped.map((result) => `${formatResultTarget(result)} | ${result.reason}`));
    }
  }

  return lines.join("\n");
}

function appendSkippedSections(lines, plan) {
  const sections = [
    ["Handmatig overgeslagen in dashboard:", plan.excludedResults],
    ["Overgeslagen door TH-filter:", plan.thFilteredResults],
    ["Overgeslagen omdat Discord User ID ontbreekt:", plan.withoutIdResults],
    ["Overgeslagen door max DM instelling:", plan.cappedResults]
  ];

  for (const [title, results] of sections) {
    if (results.length === 0) continue;
    lines.push("");
    lines.push(title);
    lines.push(...results.map((result) => `${formatResultTarget(result)} | ${result.reason}`));
  }
}

function createReportFile(run) {
  const report = buildReport(run);
  return new AttachmentBuilder(Buffer.from(report, "utf8"), {
    name: run.status === "completed" ? "cwl-reminder-resultaat.txt" : "cwl-reminder-dashboard.txt"
  });
}

function dashboardStats(run) {
  const plan = getSendPlan(run);
  const accountsInMessages = plan.membersToSend.reduce((total, group) => total + group.members.length, 0);
  return {
    totalMissing: run.parsed.members.length,
    unique: plan.groups.length,
    toSend: plan.membersToSend.length,
    accountsInMessages,
    capped: plan.cappedResults.length,
    bundled: plan.bundledResults.length,
    withoutId: plan.withoutIdResults.length,
    excluded: plan.excludedResults.length,
    thFiltered: plan.thFilteredResults.length
  };
}

function latestSentLines(run) {
  const sent = run.sendResults?.sent || [];
  if (sent.length === 0) return "Nog niemand.";

  return sent
    .slice(-8)
    .map(formatResultTarget)
    .join("\n")
    .slice(0, 1000);
}

function buildDashboardEmbed(run, mode = "dashboard") {
  const stats = dashboardStats(run);
  const sent = run.sendResults?.sent.length || 0;
  const failed = run.sendResults?.failed.length || 0;
  const skipped = run.sendResults?.skipped.length || 0;

  const statusText = {
    ready: "Klaar voor controle",
    confirming: "Wacht op bevestiging",
    sending: "Bezig met DM's versturen",
    completed: "Klaar",
    cancelled: "Geannuleerd"
  }[run.status] || run.status;

  const embed = new EmbedBuilder()
    .setTitle("CWL Reminder Dashboard")
    .setColor(run.status === "completed" ? 0x2ecc71 : run.status === "cancelled" ? 0x95a5a6 : 0x5865f2)
    .setDescription(statusText)
    .addFields(
      {
        name: "Overzicht",
        value:
          `Missing members regels: **${stats.totalMissing}**\n` +
          `Unieke Discord IDs: **${stats.unique}**\n` +
          `DM's in deze run: **${stats.toSend}**\n` +
          `Accounts in DM's: **${stats.accountsInMessages}**\n` +
          `Gebundelde accounts: **${stats.bundled}**\n` +
          `Geen Discord ID: **${stats.withoutId}**`,
        inline: true
      },
      {
        name: "Settings",
        value:
          `TH-filter: **${selectedTownHallLabel(run)}**\n` +
          `Handmatig overgeslagen: **${stats.excluded}**\n` +
          `TH-filter overgeslagen: **${stats.thFiltered}**\n` +
          `Boven max: **${stats.capped}**\n` +
          `Max DM's: **${run.settings.maxDmsPerRun}**\n` +
          `Pauze: **${(run.settings.dmDelayMs / 1000).toFixed(1)}s**`,
        inline: true
      }
    );

  if (mode === "confirm") {
    embed.addFields({
      name: "Bevestiging",
      value:
        `Je staat op het punt om **${stats.toSend}** priveberichten te versturen ` +
        `voor **${stats.accountsInMessages}** account(s). Controleer het rapport voordat je bevestigt.`
    });
  }

  if (run.status === "sending" || run.status === "completed") {
    embed.addFields(
      {
        name: "Voortgang",
        value: `Verzonden: **${sent}** / **${stats.toSend}**\nMislukt: **${failed}**\nOvergeslagen: **${skipped}**`,
        inline: true
      },
      {
        name: "Laatst verstuurd",
        value: latestSentLines(run)
      }
    );
  }

  return embed;
}

function buildTownHallSelect(run, disabled) {
  const ths = availableTownHalls(run.parsed);
  if (ths.length === 0) {
    return new StringSelectMenuBuilder()
      .setCustomId(`cwl:ths:${run.id}`)
      .setPlaceholder("Geen TH-kolom gevonden")
      .setDisabled(true)
      .addOptions(new StringSelectMenuOptionBuilder().setLabel("Geen TH-kolom gevonden").setValue("none"));
  }

  const options = [
    new StringSelectMenuOptionBuilder()
      .setLabel("Alle TH's")
      .setValue("all")
      .setDefault(!run.filters.selectedTownHalls)
  ];

  for (const th of ths.slice(0, 24)) {
    options.push(
      new StringSelectMenuOptionBuilder()
        .setLabel(`TH${th}`)
        .setValue(th)
        .setDefault(Boolean(run.filters.selectedTownHalls?.has(th)))
    );
  }

  return new StringSelectMenuBuilder()
    .setCustomId(`cwl:ths:${run.id}`)
    .setPlaceholder("Kies welke TH's een DM krijgen")
    .setMinValues(1)
    .setMaxValues(options.length)
    .setDisabled(disabled)
    .addOptions(options);
}

function eligibleMembersForExcludeMenu(run) {
  return run.parsed.members.filter((member) => matchesTownHallFilter(member, run.filters));
}

function buildExcludeSelect(run, disabled) {
  const members = eligibleMembersForExcludeMenu(run);
  const totalPages = Math.max(1, Math.ceil(members.length / EXCLUDE_PAGE_SIZE));
  run.filters.excludePage = Math.min(run.filters.excludePage, totalPages - 1);
  const pageStart = run.filters.excludePage * EXCLUDE_PAGE_SIZE;
  const pageMembers = members.slice(pageStart, pageStart + EXCLUDE_PAGE_SIZE);

  if (pageMembers.length === 0) {
    return new StringSelectMenuBuilder()
      .setCustomId(`cwl:exclude:${run.id}`)
      .setPlaceholder("Geen spelers beschikbaar")
      .setDisabled(true)
      .addOptions(new StringSelectMenuOptionBuilder().setLabel("Geen spelers beschikbaar").setValue("none"));
  }

  const options = pageMembers.map((member) => {
    const key = getMemberKey(member);
    const label = `${formatPlayerRef(member)}${member.discordId ? "" : " - geen ID"}`.slice(0, 100);
    return new StringSelectMenuOptionBuilder()
      .setLabel(label)
      .setValue(key)
      .setDescription("Selecteer om deze speler over te slaan")
      .setDefault(run.filters.excludedKeys.has(key));
  });

  return new StringSelectMenuBuilder()
    .setCustomId(`cwl:exclude:${run.id}`)
    .setPlaceholder(`Spelers overslaan, pagina ${run.filters.excludePage + 1}/${totalPages}`)
    .setMinValues(0)
    .setMaxValues(options.length)
    .setDisabled(disabled)
    .addOptions(options);
}

function buildDashboardComponents(run, mode = "dashboard") {
  const disabled = run.status === "sending" || run.status === "completed" || run.status === "cancelled";
  const stats = dashboardStats(run);

  if (mode === "confirm" && !disabled) {
    return [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`cwl:send:${run.id}`)
          .setLabel("Bevestig en verstuur")
          .setStyle(ButtonStyle.Danger),
        new ButtonBuilder()
          .setCustomId(`cwl:back:${run.id}`)
          .setLabel("Terug")
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(`cwl:report:${run.id}`)
          .setLabel("Download rapport")
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(`cwl:cancel:${run.id}`)
          .setLabel("Annuleer")
          .setStyle(ButtonStyle.Secondary)
      )
    ];
  }

  const members = eligibleMembersForExcludeMenu(run);
  const totalPages = Math.max(1, Math.ceil(members.length / EXCLUDE_PAGE_SIZE));

  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`cwl:confirm:${run.id}`)
        .setLabel("Verstuur DM's")
        .setStyle(ButtonStyle.Primary)
        .setDisabled(disabled || stats.toSend === 0),
      new ButtonBuilder()
        .setCustomId(`cwl:report:${run.id}`)
        .setLabel("Download rapport")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder()
        .setCustomId(`cwl:cancel:${run.id}`)
        .setLabel("Annuleer")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled)
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`cwl:max_down:${run.id}`)
        .setLabel("Max -10")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled),
      new ButtonBuilder()
        .setCustomId(`cwl:max_up:${run.id}`)
        .setLabel("Max +10")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled),
      new ButtonBuilder()
        .setCustomId(`cwl:delay_down:${run.id}`)
        .setLabel("Pauze -0.5s")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled),
      new ButtonBuilder()
        .setCustomId(`cwl:delay_up:${run.id}`)
        .setLabel("Pauze +0.5s")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled)
    ),
    new ActionRowBuilder().addComponents(buildTownHallSelect(run, disabled)),
    new ActionRowBuilder().addComponents(buildExcludeSelect(run, disabled)),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`cwl:exclude_prev:${run.id}`)
        .setLabel("Spelers vorige")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled || run.filters.excludePage <= 0),
      new ButtonBuilder()
        .setCustomId(`cwl:exclude_next:${run.id}`)
        .setLabel("Spelers volgende")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled || run.filters.excludePage >= totalPages - 1),
      new ButtonBuilder()
        .setCustomId(`cwl:clear_exclusions:${run.id}`)
        .setLabel("Overslaan wissen")
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(disabled || run.filters.excludedKeys.size === 0)
    )
  ];
}

async function sendReminders(client, run, onProgress) {
  const plan = getSendPlan(run);
  const skipped = [
    ...plan.withoutIdResults,
    ...plan.excludedResults,
    ...plan.thFilteredResults,
    ...plan.cappedResults
  ];

  const sent = [];
  const failed = [];
  run.sendResults = { sent, failed, skipped };

  for (const [index, group] of plan.membersToSend.entries()) {
    try {
      const user = await client.users.fetch(group.discordId);
      const message = buildReminderMessage(config.reminderMessage, group, user);
      await user.send(message);
      sent.push({ group });
    } catch (error) {
      failed.push({
        group,
        reason: error?.message || "Onbekende fout bij DM versturen."
      });
    }

    if (onProgress && (index === 0 || (index + 1) % 5 === 0 || index + 1 === plan.membersToSend.length)) {
      await onProgress(run);
    }

    if (index + 1 < plan.membersToSend.length) {
      await sleep(run.settings.dmDelayMs);
    }
  }

  return run.sendResults;
}

async function handleRemindUnregistered(interaction, client) {
  if (interaction.guildId !== config.guildId) {
    await interaction.reply({
      content: "Deze command is alleen ingesteld voor jullie eigen server.",
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  if (!hasAllowedRole(interaction)) {
    await interaction.reply({
      content: "Je hebt geen toegestane beheerrol voor deze command.",
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  const attachment = interaction.options.getAttachment("file", true);
  const memberAttachment = interaction.options.getAttachment("member_file", false);
  const optionMaxDms = interaction.options.getInteger("max_dms", false);
  const optionDelaySeconds = interaction.options.getInteger("delay_seconds", false);

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const buffer = await downloadAttachment(attachment);
  const parsed = parseMissingMembersWorkbook(buffer);
  let mappingUsed = false;

  if (memberAttachment) {
    const memberBuffer = await downloadAttachment(memberAttachment);
    const mapping = parseMemberMappingWorkbook(memberBuffer);

    if (mapping.rows.length === 0) {
      throw new Error(
        "Ik kon geen bruikbare Discord-koppelingen vinden in het ledenbestand. Ik heb minimaal een speler-tag of spelernaam plus Discord User ID/mention nodig."
      );
    }

    applyMemberMapping(parsed, mapping);
    mappingUsed = true;
  }

  const run = {
    id: crypto.randomUUID(),
    ownerId: interaction.user.id,
    status: "ready",
    parsed,
    mappingUsed,
    settings: {
      maxDmsPerRun: Math.min(optionMaxDms || config.maxDmsPerRun, 100),
      dmDelayMs: Math.min(optionDelaySeconds ? optionDelaySeconds * 1000 : config.dmDelayMs, 10000)
    },
    filters: {
      selectedTownHalls: null,
      excludedKeys: new Set(),
      excludePage: 0
    },
    sendResults: null,
    createdAt: Date.now()
  };

  dashboardRuns.set(run.id, run);
  setTimeout(() => dashboardRuns.delete(run.id), RUN_TTL_MS);

  await interaction.editReply({
    embeds: [buildDashboardEmbed(run)],
    components: buildDashboardComponents(run),
    files: [createReportFile(run)]
  });
}

function getDashboardRun(interaction) {
  const [, action, runId] = interaction.customId.split(":");
  const run = dashboardRuns.get(runId);
  return { action, runId, run };
}

async function updateDashboard(interaction, run, mode = "dashboard") {
  await interaction.update({
    embeds: [buildDashboardEmbed(run, mode)],
    components: buildDashboardComponents(run, mode)
  });
}

async function handleDashboardInteraction(interaction, client) {
  const { action, run } = getDashboardRun(interaction);

  if (!run) {
    await interaction.reply({
      content: "Dit dashboard is verlopen. Maak een nieuwe run met `/remind-unregistered`.",
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  if (!hasAllowedRole(interaction)) {
    await interaction.reply({
      content: "Je hebt geen toegestane beheerrol voor deze actie.",
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  if (action === "report") {
    await interaction.reply({
      content: "Hier is het actuele rapport.",
      files: [createReportFile(run)],
      flags: MessageFlags.Ephemeral
    });
    return;
  }

  if (run.status === "sending" || run.status === "completed" || run.status === "cancelled") {
    await updateDashboard(interaction, run);
    return;
  }

  if (interaction.isStringSelectMenu()) {
    await handleDashboardSelect(interaction, run, action);
    return;
  }

  await handleDashboardButton(interaction, client, run, action);
}

async function handleDashboardSelect(interaction, run, action) {
  if (action === "ths") {
    if (interaction.values.includes("all")) {
      run.filters.selectedTownHalls = null;
    } else {
      run.filters.selectedTownHalls = new Set(interaction.values);
    }
    run.filters.excludePage = 0;
    await updateDashboard(interaction, run);
    return;
  }

  if (action === "exclude") {
    const members = eligibleMembersForExcludeMenu(run);
    const pageStart = run.filters.excludePage * EXCLUDE_PAGE_SIZE;
    const pageMembers = members.slice(pageStart, pageStart + EXCLUDE_PAGE_SIZE);
    const pageKeys = new Set(pageMembers.map(getMemberKey));

    for (const key of pageKeys) {
      run.filters.excludedKeys.delete(key);
    }

    for (const key of interaction.values) {
      if (pageKeys.has(key)) run.filters.excludedKeys.add(key);
    }

    await updateDashboard(interaction, run);
  }
}

async function handleDashboardButton(interaction, client, run, action) {
  if (action === "cancel") {
    run.status = "cancelled";
    await updateDashboard(interaction, run);
    return;
  }

  if (action === "confirm") {
    run.status = "confirming";
    await updateDashboard(interaction, run, "confirm");
    return;
  }

  if (action === "back") {
    run.status = "ready";
    await updateDashboard(interaction, run);
    return;
  }

  if (action === "max_down") {
    run.settings.maxDmsPerRun = Math.max(1, run.settings.maxDmsPerRun - 10);
    await updateDashboard(interaction, run);
    return;
  }

  if (action === "max_up") {
    run.settings.maxDmsPerRun = Math.min(100, run.settings.maxDmsPerRun + 10);
    await updateDashboard(interaction, run);
    return;
  }

  if (action === "delay_down") {
    run.settings.dmDelayMs = Math.max(1000, run.settings.dmDelayMs - 500);
    await updateDashboard(interaction, run);
    return;
  }

  if (action === "delay_up") {
    run.settings.dmDelayMs = Math.min(10000, run.settings.dmDelayMs + 500);
    await updateDashboard(interaction, run);
    return;
  }

  if (action === "exclude_prev") {
    run.filters.excludePage = Math.max(0, run.filters.excludePage - 1);
    await updateDashboard(interaction, run);
    return;
  }

  if (action === "exclude_next") {
    const totalPages = Math.max(1, Math.ceil(eligibleMembersForExcludeMenu(run).length / EXCLUDE_PAGE_SIZE));
    run.filters.excludePage = Math.min(totalPages - 1, run.filters.excludePage + 1);
    await updateDashboard(interaction, run);
    return;
  }

  if (action === "clear_exclusions") {
    run.filters.excludedKeys.clear();
    await updateDashboard(interaction, run);
    return;
  }

  if (action === "send") {
    run.status = "sending";
    await updateDashboard(interaction, run);

    await sendReminders(client, run, async (updatedRun) => {
      await interaction.editReply({
        embeds: [buildDashboardEmbed(updatedRun)],
        components: buildDashboardComponents(updatedRun)
      });
    });

    run.status = "completed";
    await interaction.editReply({
      embeds: [buildDashboardEmbed(run)],
      components: buildDashboardComponents(run),
      files: [createReportFile(run)]
    });
  }
}

if (!config.discordToken) {
  throw new Error("DISCORD_TOKEN ontbreekt in je environment.");
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});

client.once(Events.ClientReady, (readyClient) => {
  console.log(`Ingelogd als ${readyClient.user.tag}`);
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isChatInputCommand() && interaction.commandName === "remind-unregistered") {
      await handleRemindUnregistered(interaction, client);
      return;
    }

    if (
      (interaction.isButton() || interaction.isStringSelectMenu()) &&
      interaction.customId.startsWith("cwl:")
    ) {
      await handleDashboardInteraction(interaction, client);
    }
  } catch (error) {
    const message = error?.message || "Er ging iets mis.";

    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({ content: `Fout: ${message}`, components: [], files: [] });
    } else {
      await interaction.reply({ content: `Fout: ${message}`, flags: MessageFlags.Ephemeral });
    }
  }
});

async function main() {
  if (config.registerCommandsOnStart) {
    await registerCommands();
  }

  await client.login(config.discordToken);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
