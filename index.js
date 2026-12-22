const http = require("http");
const {
  Client,
  GatewayIntentBits,
  SlashCommandBuilder,
  REST,
  Routes,
  MessageFlags,
} = require("discord.js");
const { joinVoiceChannel, getVoiceConnection } = require("@discordjs/voice");

const OWNER_ID = (process.env.OWNER_ID || "1482844666952155147").trim();

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});

const PORT = process.env.PORT || 3000;
http
  .createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("AFK Voice Bot is running");
  })
  .listen(PORT, () => {
    console.log(`[http] listening on ${PORT}`);
  });

const commands = [
  new SlashCommandBuilder()
    .setName("join")
    .setDescription("Join a voice channel and stay AFK")
    .addStringOption((opt) =>
      opt
        .setName("channel_id")
        .setDescription("Voice channel ID (optional)")
        .setRequired(false)
    ),
  new SlashCommandBuilder()
    .setName("leave")
    .setDescription("Leave the current voice channel"),
  new SlashCommandBuilder()
    .setName("status")
    .setDescription("Show current voice channel"),
].map((cmd) => cmd.toJSON());

function isOwner(interaction) {
  return Boolean(OWNER_ID && interaction.user.id === OWNER_ID);
}

async function registerSlashCommands() {
  const token = process.env.DISCORD_TOKEN;
  const clientId = process.env.CLIENT_ID;
  if (!token || !clientId) {
    console.error("[bot] missing DISCORD_TOKEN or CLIENT_ID");
    return;
  }

  const rest = new REST({ version: "10" }).setToken(token);
  await rest.put(Routes.applicationCommands(clientId), { body: commands });
  console.log("[bot] slash commands registered");
}

client.once("clientReady", async () => {
  console.log(`[bot] logged in as ${client.user.tag}`);
  try {
    await registerSlashCommands();
  } catch (err) {
    console.error("[bot] failed to register slash commands:", err.message || err);
  }
});

client.on("interactionCreate", async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  if (!isOwner(interaction)) {
    await interaction
      .reply({
        content: "🔒 You cannot use this bot.",
        flags: MessageFlags.Ephemeral,
      })
      .catch(console.error);
    return;
  }

  if (!interaction.guild) {
    await interaction
      .reply({
        content: "Use this command inside a server.",
        flags: MessageFlags.Ephemeral,
      })
      .catch(console.error);
    return;
  }

  await interaction
    .deferReply({
      flags: interaction.commandName === "status" ? MessageFlags.Ephemeral : 0,
    })
    .catch(() => null);

  if (interaction.commandName === "join") {
    const providedId = interaction.options.getString("channel_id")?.trim();
    let voiceChannel = null;

    if (providedId) {
      const ch = await interaction.guild.channels
        .fetch(providedId)
        .catch(() => null);
      if (ch && ch.isVoiceBased()) voiceChannel = ch;
    } else {
      const member = await interaction.guild.members
        .fetch(interaction.user.id)
        .catch(() => null);
      voiceChannel = member?.voice?.channel || null;
    }

    if (!voiceChannel) {
      await interaction
        .editReply({
          content: "🎧 Join a voice channel first or pass `channel_id`.",
        })
        .catch(console.error);
      return;
    }

    try {
      const existing = getVoiceConnection(interaction.guild.id);
      if (existing) {
        existing.destroy();
      }

      const connection = joinVoiceChannel({
        channelId: voiceChannel.id,
        guildId: interaction.guild.id,
        adapterCreator: interaction.guild.voiceAdapterCreator,
        selfDeaf: true,
        selfMute: false,
      });

      connection.on("error", (err) => {
        console.error(`[voice:${interaction.guild.id}]`, err.message || err);
      });

      await interaction
        .editReply({
          content: `🎙️ Joined **${voiceChannel.name}** (\`${voiceChannel.id}\`).`,
        })
        .catch(console.error);
    } catch (err) {
      console.error("[join]", err.message || err);
      await interaction
        .editReply({ content: "⚠️ Failed to join voice channel." })
        .catch(console.error);
    }
    return;
  }

  if (interaction.commandName === "leave") {
    const connection = getVoiceConnection(interaction.guild.id);
    if (connection) {
      connection.destroy();
    }
    if (interaction.guild.members.me?.voice?.channel) {
      await interaction.guild.members.me.voice.disconnect().catch(() => {});
    }

    await interaction
      .editReply({ content: "👋 Left the voice channel." })
      .catch(console.error);
    return;
  }

  if (interaction.commandName === "status") {
    const connection = getVoiceConnection(interaction.guild.id);
    const currentId =
      interaction.guild.members.me?.voice?.channelId ||
      connection?.joinConfig?.channelId;

    await interaction
      .editReply({
        content: currentId ? `🎙️ Connected to <#${currentId}>.` : "🔇 Disconnected.",
      })
      .catch(console.error);
  }
});

process.on("unhandledRejection", (err) => {
  console.error("[unhandledRejection]", err?.message || err);
});

client.login(process.env.DISCORD_TOKEN);
