const http = require("http");
const {
  Client,
  GatewayIntentBits,
  SlashCommandBuilder,
  REST,
  Routes,
} = require("discord.js");
const {
  joinVoiceChannel,
  getVoiceConnection,
  VoiceConnectionStatus,
  entersState,
} = require("@discordjs/voice");

const OWNER_ID = process.env.OWNER_ID || "1482844666952155147";
const desiredVoiceChannels = new Map(); // guildId -> channelId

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
    console.log(`HTTP server listening on port ${PORT}`);
  });

const commands = [
  new SlashCommandBuilder()
    .setName("join")
    .setDescription("Join your current voice channel and stay AFK"),
  new SlashCommandBuilder()
    .setName("leave")
    .setDescription("Leave the current voice channel"),
  new SlashCommandBuilder()
    .setName("status")
    .setDescription("Show current voice connection status"),
].map((cmd) => cmd.toJSON());

function isOwner(interaction) {
  return Boolean(OWNER_ID && interaction.user.id === OWNER_ID);
}

function attachAutoReconnect(connection, guild) {
  connection.on(VoiceConnectionStatus.Disconnected, async () => {
    const targetChannelId = desiredVoiceChannels.get(guild.id);
    if (!targetChannelId) return;

    try {
      await Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
        entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
      ]);
    } catch {
      connection.destroy();
      const channel = await guild.channels
        .fetch(targetChannelId)
        .catch(() => null);
      if (channel && channel.isVoiceBased()) {
        connectToChannel(channel);
      }
    }
  });

  connection.on("error", (err) => {
    console.error(`Voice error in ${guild.id}:`, err);
  });
}

function connectToChannel(voiceChannel) {
  const guild = voiceChannel.guild;
  desiredVoiceChannels.set(guild.id, voiceChannel.id);

  const connection = joinVoiceChannel({
    channelId: voiceChannel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: true,
    selfMute: false,
  });

  attachAutoReconnect(connection, guild);
  return connection;
}

async function registerSlashCommands() {
  const token = process.env.DISCORD_TOKEN;
  const clientId = process.env.CLIENT_ID;
  if (!token || !clientId) {
    console.error("Missing DISCORD_TOKEN or CLIENT_ID.");
    return;
  }

  const rest = new REST({ version: "10" }).setToken(token);
  await rest.put(Routes.applicationCommands(clientId), { body: commands });
  console.log("Voice bot slash commands registered.");
}

client.once("ready", async () => {
  console.log(`Voice bot logged in as ${client.user.tag}`);
  try {
    await registerSlashCommands();
  } catch (err) {
    console.error("Failed to register slash commands:", err);
  }
});

client.on("interactionCreate", async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  if (!isOwner(interaction)) {
    await interaction
      .reply({ content: "🔒 You cannot use this bot.", ephemeral: true })
      .catch(console.error);
    return;
  }

  if (!interaction.guild) {
    await interaction
      .reply({ content: "Use this command inside a server.", ephemeral: true })
      .catch(console.error);
    return;
  }

  if (interaction.commandName === "join") {
    const member = await interaction.guild.members
      .fetch(interaction.user.id)
      .catch(() => null);
    const voiceChannel = member?.voice?.channel;

    if (!voiceChannel) {
      await interaction
        .reply({ content: "🎧 Join a voice channel first.", ephemeral: true })
        .catch(console.error);
      return;
    }

    try {
      connectToChannel(voiceChannel);
      await interaction
        .reply({ content: `🎙️ Connected to **${voiceChannel.name}**.` })
        .catch(console.error);
    } catch (err) {
      console.error("Join error:", err);
      await interaction
        .reply({ content: "⚠️ Failed to join voice channel.", ephemeral: true })
        .catch(console.error);
    }
    return;
  }

  if (interaction.commandName === "leave") {
    desiredVoiceChannels.delete(interaction.guild.id);
    const connection = getVoiceConnection(interaction.guild.id);
    if (!connection) {
      await interaction
        .reply({ content: "🔇 Not in any voice channel.", ephemeral: true })
        .catch(console.error);
      return;
    }

    connection.destroy();
    await interaction
      .reply({ content: "👋 Left the voice channel." })
      .catch(console.error);
    return;
  }

  if (interaction.commandName === "status") {
    const connection = getVoiceConnection(interaction.guild.id);
    if (!connection) {
      await interaction
        .reply({ content: "🔇 Disconnected.", ephemeral: true })
        .catch(console.error);
      return;
    }
    const channelId = connection.joinConfig.channelId;
    await interaction
      .reply({ content: `🎙️ Connected to <#${channelId}>.`, ephemeral: true })
      .catch(console.error);
  }
});

process.on("unhandledRejection", (err) => {
  console.error("Unhandled rejection:", err);
});

client.login(process.env.DISCORD_TOKEN);
