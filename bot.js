require('dotenv').config();
const {
    Client,
    GatewayIntentBits,
    Partials,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    REST,
    Routes,
    SlashCommandBuilder,
    Colors,
    ChannelType,
    Collection,
    PermissionFlagsBits
} = require('discord.js');

// --------------------- CLIENT ---------------------
const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.MessageContent
    ],
    partials: [Partials.Channel, Partials.Message, Partials.User]
});

// --------------------- CONFIG ---------------------
const config = {
    guildId: process.env.GUILD_ID,
    ticketCategory: process.env.TICKET_CATEGORY,
    supportRole: process.env.SUPPORT_ROLE,
    logChannel: process.env.LOG_CHANNEL,
    supportPanelChannel: process.env.SUPPORT_PANEL_CHANNEL,
    embedColor: Colors.Blue,
    footerText: 'Sistema de Suporte',
    deleteDelay: 5000,
    cooldownDuration: 5000,
    maxTicketsPerUser: 1
};

// --------------------- LOGGER ---------------------
const logger = {
    info: msg => console.log(`[INFO] ${new Date().toISOString()} - ${msg}`),
    success: msg => console.log(`[SUCCESS] ${new Date().toISOString()} - ${msg}`),
    warn: msg => console.warn(`[WARN] ${new Date().toISOString()} - ${msg}`),
    error: (msg, error) => console.error(`[ERROR] ${new Date().toISOString()} - ${msg}`, error),
    async logToChannel(guild, options) {
        if (!config.logChannel) return;
        const channel = guild.channels.cache.get(config.logChannel);
        if (!channel) return;
        const embed = new EmbedBuilder()
            .setTitle(options.title)
            .setDescription(options.description)
            .setColor(options.color || config.embedColor)
            .setTimestamp()
            .setFooter({ text: config.footerText });
        if (options.fields) embed.addFields(options.fields);
        await channel.send({ embeds: [embed] });
    }
};

// --------------------- PERMISSIONS ---------------------
function checkPermissions(member, permissions) {
    if (!member || !permissions) return false;
    return member.permissions.has(permissions);
}

// --------------------- EMBED BUILDER ---------------------
function createEmbed(title, description, fields = [], color = config.embedColor) {
    const embed = new EmbedBuilder()
        .setTitle(title)
        .setDescription(description)
        .setColor(color)
        .setTimestamp()
        .setFooter({ text: config.footerText });
    if (fields.length > 0) embed.addFields(fields);
    return embed;
}

// --------------------- COOLDOWN ---------------------
const cooldowns = new Collection();
function applyCooldown(userId, commandName) {
    const now = Date.now();
    const timestamps = cooldowns.get(commandName) || cooldowns.set(commandName, new Collection()).get(commandName);

    if (timestamps.has(userId)) {
        const expirationTime = timestamps.get(userId) + config.cooldownDuration;
        if (now < expirationTime) return (expirationTime - now) / 1000;
    }

    timestamps.set(userId, now);
    setTimeout(() => timestamps.delete(userId), config.cooldownDuration);
    return false;
}

// --------------------- SLASH COMMANDS ---------------------
const commands = [
    new SlashCommandBuilder()
        .setName('ticket')
        .setDescription('Sistema de tickets de suporte')
        .addSubcommand(sub => sub.setName('criar').setDescription('Cria um novo ticket'))
        .addSubcommand(sub => sub.setName('info').setDescription('Informações sobre o sistema de tickets')),
    new SlashCommandBuilder()
        .setName('moderation')
        .setDescription('Comandos de moderação')
        .addSubcommand(sub =>
            sub.setName('ban')
                .setDescription('Bane um usuário')
                .addUserOption(opt => opt.setName('usuario').setDescription('Usuário a ser banido').setRequired(true))
                .addStringOption(opt => opt.setName('razao').setDescription('Razão do banimento'))
        )
        .addSubcommand(sub =>
            sub.setName('clear')
                .setDescription('Limpa mensagens')
                .addIntegerOption(opt => opt.setName('quantidade').setDescription('Quantidade de mensagens').setRequired(true))
        )
];

// --------------------- TICKET HANDLERS ---------------------
const creatingTicket = new Set();

async function handleTicketCreation(interaction) {
    if (creatingTicket.has(interaction.user.id))
        return interaction.reply({ content: '⏳ Você já está criando um ticket...', ephemeral: true });

    creatingTicket.add(interaction.user.id);

    try {
        // Buscar todos os canais do servidor, garantindo que o cache esteja atualizado
        const channels = await interaction.guild.channels.fetch();
        const existing = channels.filter(ch =>
            ch.name === `ticket-${interaction.user.id}` && ch.parentId === config.ticketCategory
        );

        if (existing.size >= config.maxTicketsPerUser) {
            return interaction.reply({ content: '❌ Você já tem um ticket aberto!', ephemeral: true });
        }

        const channel = await interaction.guild.channels.create({
            name: `ticket-${interaction.user.id}`,
            type: ChannelType.GuildText,
            parent: config.ticketCategory,
            permissionOverwrites: [
                { id: interaction.guild.id, deny: [PermissionFlagsBits.ViewChannel] },
                { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages] },
                { id: config.supportRole, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages] }
            ]
        });

        const closeButton = new ButtonBuilder()
            .setCustomId('fechar_ticket')
            .setLabel('Fechar Ticket')
            .setStyle(ButtonStyle.Danger)
            .setEmoji('🔒');

        const row = new ActionRowBuilder().addComponents(closeButton);
        const embed = createEmbed('🎫 Ticket Criado', `Ticket criado por ${interaction.user.tag}\nAguarde atendimento da equipe.`);

        await channel.send({ embeds: [embed], components: [row] });
        await interaction.reply({ content: `✅ Ticket criado: ${channel}`, ephemeral: true });

        await logger.logToChannel(interaction.guild, {
            title: '🎫 Novo Ticket',
            description: `**Usuário:** ${interaction.user.tag}\n**Canal:** ${channel.name}`
        });

    } catch (error) {
        logger.error('Erro ao criar ticket:', error);
        if (interaction.replied) await interaction.followUp({ content: '❌ Não foi possível criar o ticket.', ephemeral: true });
        else await interaction.reply({ content: '❌ Não foi possível criar o ticket.', ephemeral: true });
    } finally {
        creatingTicket.delete(interaction.user.id);
    }
}

async function handleTicketClosure(interaction) {
    if (!interaction.channel.name.startsWith('ticket-'))
        return interaction.reply({ content: '❌ Apenas em tickets!', ephemeral: true });

    await logger.logToChannel(interaction.guild, {
        title: '🔒 Ticket Fechado',
        description: `**Canal:** ${interaction.channel.name}\n**Por:** ${interaction.user.tag}`
    });

    await interaction.reply({ content: '🔒 Ticket será fechado em 5s...', ephemeral: true });
    setTimeout(() => interaction.channel.delete().catch(err => logger.error('Erro ao deletar canal:', err)), config.deleteDelay);
}

// --------------------- INTERACTIONS ---------------------
client.on('interactionCreate', async interaction => {
    try {
        if (interaction.isChatInputCommand()) {
            const cd = applyCooldown(interaction.user.id, interaction.commandName);
            if (cd) return interaction.reply({ content: `⏰ Aguarde ${cd.toFixed(1)}s`, ephemeral: true });

            if (interaction.commandName === 'ticket') {
                const sub = interaction.options.getSubcommand();
                if (sub === 'criar') {
                    const button = new ButtonBuilder()
                        .setCustomId('abrir_ticket')
                        .setLabel('Abrir Ticket')
                        .setStyle(ButtonStyle.Secondary)
                        .setEmoji('🎫');
                    const row = new ActionRowBuilder().addComponents(button);
                    const embed = createEmbed('💜 Precisa de ajuda?', 'Clique no botão abaixo para abrir um ticket.');
                    await interaction.reply({ embeds: [embed], components: [row], ephemeral: true });
                } else if (sub === 'info') {
                    const embed = createEmbed('ℹ️ Informações', 'Sistema de tickets', [
                        { name: 'Como usar', value: 'Use /ticket criar' },
                        { name: 'Limite', value: `${config.maxTicketsPerUser} ticket(s) por usuário` }
                    ]);
                    await interaction.reply({ embeds: [embed], ephemeral: true });
                }
            }

            if (interaction.commandName === 'moderation') {
                const sub = interaction.options.getSubcommand();
                if (sub === 'ban') {
                    const user = interaction.options.getUser('usuario');
                    const reason = interaction.options.getString('razao') || 'Sem razão especificada';
                    if (!checkPermissions(interaction.member, PermissionFlagsBits.BanMembers))
                        return interaction.reply({ content: '❌ Sem permissão.', ephemeral: true });
                    await interaction.guild.members.ban(user, { reason });
                    await interaction.reply({ content: `✅ ${user.tag} banido!`, ephemeral: true });
                } else if (sub === 'clear') {
                    const amount = interaction.options.getInteger('quantidade');
                    if (!checkPermissions(interaction.member, PermissionFlagsBits.ManageMessages))
                        return interaction.reply({ content: '❌ Sem permissão.', ephemeral: true });
                    const deleted = await interaction.channel.bulkDelete(amount, true);
                    await interaction.reply({ content: `✅ ${deleted.size} mensagens apagadas.`, ephemeral: true });
                }
            }
        }

        if (interaction.isButton()) {
            if (interaction.replied || interaction.deferred) return;
            if (interaction.customId === 'abrir_ticket') await handleTicketCreation(interaction);
            else if (interaction.customId === 'fechar_ticket') await handleTicketClosure(interaction);
        }

    } catch (error) {
        logger.error('Erro na interação:', error);
        if (interaction.replied) await interaction.followUp({ content: '❌ Ocorreu um erro.', ephemeral: true });
        else await interaction.reply({ content: '❌ Ocorreu um erro.', ephemeral: true });
    }
});

// --------------------- SUPORTE PANEL ---------------------
async function setupSupportPanel() {
    const panelChannel = client.channels.cache.get(config.supportPanelChannel);
    if (!panelChannel) return logger.warn('Canal de painel de suporte não encontrado!');

    try {
        const pinnedMessages = await panelChannel.messages.fetchPinned();
        if (pinnedMessages.find(msg => msg.author.id === client.user.id)) return;

        const embedPanel = createEmbed('💜 Precisa de ajuda?', 'Clique no botão abaixo para abrir um ticket.');
        const buttonPanel = new ButtonBuilder()
            .setCustomId('abrir_ticket')
            .setLabel('Abrir Ticket')
            .setStyle(ButtonStyle.Secondary)
            .setEmoji('🎫');
        const rowPanel = new ActionRowBuilder().addComponents(buttonPanel);

        const sent = await panelChannel.send({ embeds: [embedPanel], components: [rowPanel] });
        await sent.pin();
        logger.success('Painel de suporte enviado e fixado!');
    } catch (error) {
        logger.error('Erro ao configurar painel de suporte:', error);
    }
}

// --------------------- BOT INIT ---------------------
client.once('ready', async () => {
    logger.success(`Bot ${client.user.tag} iniciado com sucesso!`);
    await setupSupportPanel();
});

// --------------------- COMMAND REGISTRATION ---------------------
async function registerCommands() {
    const rest = new REST({ version: '10' }).setToken(process.env.BOT_TOKEN);
    try {
        await rest.put(Routes.applicationGuildCommands(process.env.CLIENT_ID, config.guildId), { body: commands });
        logger.success('Comandos registrados!');
    } catch (error) {
        logger.error('Erro ao registrar comandos:', error);
    }
}

// --------------------- START BOT ---------------------
(async () => {
    await registerCommands();
    await client.login(process.env.BOT_TOKEN);
})();
