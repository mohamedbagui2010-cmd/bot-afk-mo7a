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
const ENV_VOICE_CHANNEL_ID = (
  process.env.VOICE_CHANNEL_ID || "1583907325612265542"
).trim();

const desiredVoiceChannels = new Map(); // guildId -> channelId
const reconnectTimers = new Map(); // guildId -> Timeout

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
    .setDescription("Join your current voice channel and stay AFK")
    .addStringOption((opt) =>
      opt
        .setName("channel_id")
        .setDescription("Optional voice channel ID to lock onto")
        .setRequired(false)
    ),
  new SlashCommandBuilder()
    .setName("leave")
    .setDescription("Leave the current voice channel and disable lock"),
  new SlashCommandBuilder()
    .setName("status")
    .setDescription("Show current voice connection status"),
].map((cmd) => cmd.toJSON());

function isOwner(interaction) {
  return Boolean(OWNER_ID && interaction.user.id === OWNER_ID);
}

function scheduleReconnect(guild, channelId, delayMs = 600) {
  if (!channelId) return;
  const existing = reconnectTimers.get(guild.id);
  if (existing) clearTimeout(existing);

  const timer = setTimeout(async () => {
    reconnectTimers.delete(guild.id);
    if (desiredVoiceChannels.get(guild.id) !== channelId) return;

    const channel = await guild.channels.fetch(channelId).catch(() => null);
    if (channel && channel.isVoiceBased()) {
      console.log(`[voice] reconnecting to ${channel.id} in ${guild.id}`);
      connectToChannel(channel, true);
    } else {
      console.warn(`[voice] target channel unavailable: ${channelId}`);
    }
  }, delayMs);

  reconnectTimers.set(guild.id, timer);
}

function attachAutoReconnect(connection, guild) {
  connection.on(VoiceConnectionStatus.Disconnected, async () => {
    const targetChannelId = desiredVoiceChannels.get(guild.id);
    if (!targetChannelId) return;

    try {
      await Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, 2_500),
        entersState(connection, VoiceConnectionStatus.Connecting, 2_500),
      ]);
    } catch {
      try {
        connection.destroy();
      } catch {}
      scheduleReconnect(guild, targetChannelId, 500);
    }
  });

  connection.on(VoiceConnectionStatus.Destroyed, () => {
    const targetChannelId = desiredVoiceChannels.get(guild.id);
    if (targetChannelId) {
      scheduleReconnect(guild, targetChannelId, 700);
    }
  });

  connection.on("error", (err) => {
    console.error(`[voice:${guild.id}]`, err.message || err);
  });
}

function connectToChannel(voiceChannel, forceRecreate = false) {
  const guild = voiceChannel.guild;
  desiredVoiceChannels.set(guild.id, voiceChannel.id);

  const existing = getVoiceConnection(guild.id);
  if (existing) {
    const sameChannel = existing.joinConfig.channelId === voiceChannel.id;
    const isReady = existing.state.status === VoiceConnectionStatus.Ready;
    if (!forceRecreate && sameChannel && isReady) {
      return existing;
    }
    try {
      existing.destroy();
    } catch {}
  }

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

  if (ENV_VOICE_CHANNEL_ID) {
    const channel = await client.channels
      .fetch(ENV_VOICE_CHANNEL_ID)
      .catch(() => null);
    if (channel && channel.isVoiceBased()) {
      connectToChannel(channel, true);
      console.log(`[voice] auto-joined ${channel.id}`);
    } else {
      console.warn(`[voice] channel not found: ${ENV_VOICE_CHANNEL_ID}`);
    }
  }
});

client.on("voiceStateUpdate", (oldState, newState) => {
  if (!client.user) return;
  if (newState.id !== client.user.id) return;

  const guild = newState.guild || oldState.guild;
  if (!guild) return;

  const lockedChannelId = desiredVoiceChannels.get(guild.id);
  if (!lockedChannelId) return;

  if (!newState.channelId) {
    console.log(
      `[voice] disconnected from ${lockedChannelId}, reconnecting...`
    );
    scheduleReconnect(guild, lockedChannelId, 500);
    return;
  }

  if (newState.channelId !== lockedChannelId) {
    console.log(
      `[voice] moved to ${newState.channelId}, returning to ${lockedChannelId}`
    );
    scheduleReconnect(guild, lockedChannelId, 500);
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
        .reply({
          content: "🎧 Join a voice channel first or pass `channel_id`.",
          ephemeral: true,
        })
        .catch(console.error);
      return;
    }

    try {
      connectToChannel(voiceChannel, true);
      await interaction
        .reply({
          content: `🔒 Locked onto **${voiceChannel.name}** (\`${voiceChannel.id}\`).`,
        })
        .catch(console.error);
    } catch (err) {
      console.error("[join]", err.message || err);
      await interaction
        .reply({ content: "⚠️ Failed to join voice channel.", ephemeral: true })
        .catch(console.error);
    }
    return;
  }

  if (interaction.commandName === "leave") {
    desiredVoiceChannels.delete(interaction.guild.id);
    const timer = reconnectTimers.get(interaction.guild.id);
    if (timer) {
      clearTimeout(timer);
      reconnectTimers.delete(interaction.guild.id);
    }

    const connection = getVoiceConnection(interaction.guild.id);
    if (connection) {
      connection.destroy();
    }
    if (interaction.guild.members.me?.voice?.channel) {
      await interaction.guild.members.me.voice.disconnect().catch(() => {});
    }

    await interaction
      .reply({ content: "👋 Left the voice channel and unlocked." })
      .catch(console.error);
    return;
  }

  if (interaction.commandName === "status") {
    const lockedId = desiredVoiceChannels.get(interaction.guild.id);
    const connection = getVoiceConnection(interaction.guild.id);
    const currentId =
      interaction.guild.members.me?.voice?.channelId ||
      connection?.joinConfig?.channelId;

    if (!currentId && !lockedId) {
      await interaction
        .reply({ content: "🔇 Disconnected.", ephemeral: true })
        .catch(console.error);
      return;
    }

    await interaction
      .reply({
        content: `🎙️ Current: ${currentId ? `<#${currentId}>` : "none"} | 🔒 Lock: ${lockedId ? `<#${lockedId}>` : "off"}.`,
        ephemeral: true,
      })
      .catch(console.error);
  }
});

process.on("unhandledRejection", (err) => {
  console.error("[unhandledRejection]", err?.message || err);
});

client.login(process.env.DISCORD_TOKEN);
