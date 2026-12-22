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
const reconnectAttempts = new Map(); // guildId -> number
const reconnectingGuilds = new Set(); // guildId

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

function clearReconnectTimer(guildId) {
  const timer = reconnectTimers.get(guildId);
  if (timer) {
    clearTimeout(timer);
    reconnectTimers.delete(guildId);
  }
}

function isInTargetChannel(guild, channelId) {
  const meChannelId = guild.members.me?.voice?.channelId;
  const conn = getVoiceConnection(guild.id);
  return (
    meChannelId === channelId &&
    conn &&
    conn.joinConfig.channelId === channelId &&
    [
      VoiceConnectionStatus.Ready,
      VoiceConnectionStatus.Connecting,
      VoiceConnectionStatus.Signalling,
    ].includes(conn.state.status)
  );
}

function scheduleReconnect(guild, channelId, baseDelayMs = 1500) {
  if (!channelId) return;

  if (isInTargetChannel(guild, channelId)) {
    clearReconnectTimer(guild.id);
    reconnectingGuilds.delete(guild.id);
    reconnectAttempts.delete(guild.id);
    return;
  }

  if (reconnectTimers.has(guild.id)) return;

  const attempts = reconnectAttempts.get(guild.id) || 0;
  const delay = Math.min(baseDelayMs + attempts * 1500, 8000);

  const timer = setTimeout(async () => {
    reconnectTimers.delete(guild.id);
    if (desiredVoiceChannels.get(guild.id) !== channelId) {
      reconnectingGuilds.delete(guild.id);
      return;
    }

    if (reconnectingGuilds.has(guild.id)) return;
    reconnectingGuilds.add(guild.id);

    try {
      const channel = await guild.channels.fetch(channelId).catch(() => null);
      if (!channel || !channel.isVoiceBased()) {
        console.warn(`[voice] target channel unavailable: ${channelId}`);
        return;
      }

      if (isInTargetChannel(guild, channelId)) {
        reconnectAttempts.delete(guild.id);
        return;
      }

      reconnectAttempts.set(guild.id, attempts + 1);
      console.log(
        `[voice] reconnecting to ${channel.id} (attempt ${attempts + 1})`
      );
      connectToChannel(channel, true);
    } finally {
      setTimeout(() => reconnectingGuilds.delete(guild.id), 1500);
    }
  }, delay);

  reconnectTimers.set(guild.id, timer);
}

function attachAutoReconnect(connection, guild) {
  let handlingDisconnect = false;

  connection.on(VoiceConnectionStatus.Ready, () => {
    handlingDisconnect = false;
    setTimeout(() => {
      const targetChannelId = desiredVoiceChannels.get(guild.id);
      if (
        targetChannelId &&
        guild.members.me?.voice?.channelId === targetChannelId &&
        connection.state.status === VoiceConnectionStatus.Ready
      ) {
        reconnectAttempts.delete(guild.id);
      }
    }, 3000);
  });

  connection.on(VoiceConnectionStatus.Disconnected, async () => {
    if (handlingDisconnect) return;
    handlingDisconnect = true;

    const targetChannelId = desiredVoiceChannels.get(guild.id);
    if (!targetChannelId) return;

    try {
      await Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, 4_000),
        entersState(connection, VoiceConnectionStatus.Connecting, 4_000),
      ]);
      handlingDisconnect = false;
    } catch {
      try {
        connection.destroy();
      } catch {}
      scheduleReconnect(guild, targetChannelId, 1500);
    }
  });

  connection.on(VoiceConnectionStatus.Destroyed, () => {
    const targetChannelId = desiredVoiceChannels.get(guild.id);
    if (!targetChannelId) return;
    if (guild.members.me?.voice?.channelId === targetChannelId) return;
    scheduleReconnect(guild, targetChannelId, 1800);
  });

  connection.on("error", (err) => {
    console.error(`[voice:${guild.id}]`, err.message || err);
  });
}

function connectToChannel(voiceChannel, forceRecreate = false) {
  const guild = voiceChannel.guild;
  desiredVoiceChannels.set(guild.id, voiceChannel.id);

  const existing = getVoiceConnection(guild.id);
  const meChannelId = guild.members.me?.voice?.channelId;

  if (existing) {
    const sameChannel = existing.joinConfig.channelId === voiceChannel.id;
    const activeState = [
      VoiceConnectionStatus.Ready,
      VoiceConnectionStatus.Connecting,
      VoiceConnectionStatus.Signalling,
    ].includes(existing.state.status);

    if (!forceRecreate && sameChannel && activeState) {
      return existing;
    }
    if (sameChannel && meChannelId === voiceChannel.id && activeState) {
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

  if (newState.channelId === lockedChannelId) {
    clearReconnectTimer(guild.id);
    return;
  }

  if (!newState.channelId) {
    console.log(
      `[voice] disconnected from ${lockedChannelId}, scheduling rejoin`
    );
    scheduleReconnect(guild, lockedChannelId, 1500);
    return;
  }

  console.log(
    `[voice] moved to ${newState.channelId}, returning to ${lockedChannelId}`
  );
  scheduleReconnect(guild, lockedChannelId, 1500);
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
      reconnectAttempts.delete(interaction.guild.id);
      clearReconnectTimer(interaction.guild.id);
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
    reconnectAttempts.delete(interaction.guild.id);
    reconnectingGuilds.delete(interaction.guild.id);
    clearReconnectTimer(interaction.guild.id);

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
