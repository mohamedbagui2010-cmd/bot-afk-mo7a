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
