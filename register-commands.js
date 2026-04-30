const { REST, Routes, SlashCommandBuilder } = require("discord.js");
const config = require("./config");

async function registerCommands() {
  if (!config.discordToken) throw new Error("DISCORD_TOKEN ontbreekt in je environment.");
  if (!config.clientId) throw new Error("DISCORD_CLIENT_ID ontbreekt in je environment.");
  if (!config.guildId) throw new Error("DISCORD_GUILD_ID ontbreekt in je environment.");

  const command = new SlashCommandBuilder()
    .setName("remind-unregistered")
    .setDescription("Open een dashboard voor CWL-reminders.")
    .addAttachmentOption((option) =>
      option
        .setName("file")
        .setDescription("ClashPerk Excel export met het tabblad Missing members.")
        .setRequired(true)
    )
    .addAttachmentOption((option) =>
      option
        .setName("member_file")
        .setDescription("Optioneel ledenbestand met Player Tags en Discord User IDs.")
        .setRequired(false)
    )
    .addIntegerOption((option) =>
      option
        .setName("max_dms")
        .setDescription("Maximum aantal DM's voor deze run.")
        .setMinValue(1)
        .setMaxValue(100)
        .setRequired(false)
    )
    .addIntegerOption((option) =>
      option
        .setName("delay_seconds")
        .setDescription("Aantal seconden pauze tussen DM's.")
        .setMinValue(1)
        .setMaxValue(10)
        .setRequired(false)
    );

  const rest = new REST({ version: "10" }).setToken(config.discordToken);

  await rest.put(Routes.applicationGuildCommands(config.clientId, config.guildId), {
    body: [command.toJSON()]
  });

  console.log("Slash command geregistreerd voor deze Discord-server.");
}

if (require.main === module) {
  registerCommands().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = {
  registerCommands
};
