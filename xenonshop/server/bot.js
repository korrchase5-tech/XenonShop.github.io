const {
  Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, EmbedBuilder, ActionRowBuilder,
  ButtonBuilder, ButtonStyle, ChannelType, PermissionFlagsBits, MessageFlags, Events,
} = require('discord.js');

module.exports = function startBot(ctx) {
  const { store, events, PRODUCTS, SITE_URL, fmt, markPaid, deliver, cancel, downloadLinks, normName, LINK_DAYS } = ctx;
  const { DISCORD_TOKEN, DISCORD_CLIENT_ID, DISCORD_GUILD_ID, STAFF_ROLE_ID, ORDERS_CHANNEL_ID, TICKET_CATEGORY_ID } = process.env;
  const GREEN = 0x4cf08f, AMBER = 0xf5b942, RED = 0xff6b6b, GREY = 0x6b7a72;
  const EPHEMERAL = MessageFlags.Ephemeral;

  const client = new Client({ intents: [GatewayIntentBits.Guilds] });

  /* ---------- slash commands ---------- */
  const commands = [
    new SlashCommandBuilder().setName('claim').setDescription('Link your website order to Discord and open a private ticket')
      .addStringOption(o => o.setName('order').setDescription('Your order number, e.g. XEN-ABC123').setRequired(true)),
    new SlashCommandBuilder().setName('myorders').setDescription('Show the status of your claimed orders'),
    new SlashCommandBuilder().setName('products').setDescription('List what XenonShop sells'),
    new SlashCommandBuilder().setName('order').setDescription('Staff: look up an order')
      .addStringOption(o => o.setName('number').setDescription('Order number').setRequired(true))
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),
    new SlashCommandBuilder().setName('orders').setDescription('Staff: list orders by status')
      .addStringOption(o => o.setName('status').setDescription('Which orders').addChoices(
        { name: 'Pending payment', value: 'pending' }, { name: 'Paid, not delivered', value: 'paid' },
        { name: 'Delivered', value: 'delivered' }, { name: 'Cancelled', value: 'cancelled' }))
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),
    new SlashCommandBuilder().setName('resend').setDescription('Staff: send a delivered order\'s download links again')
      .addStringOption(o => o.setName('number').setDescription('Order number').setRequired(true))
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),
  ].map(c => c.toJSON());

  /* ---------- helpers ---------- */
  const isStaff = member => !!member && (
    (STAFF_ROLE_ID && member.roles?.cache?.has(STAFF_ROLE_ID)) ||
    member.permissions?.has(PermissionFlagsBits.ManageGuild));

  const STATUS = {
    pending:   { label: 'Waiting for payment', color: AMBER },
    paid:      { label: 'Paid, ready to deliver', color: GREEN },
    delivered: { label: 'Delivered', color: GREEN },
    cancelled: { label: 'Cancelled', color: RED },
  };

  function orderEmbed(o) {
    const s = STATUS[o.status];
    const e = new EmbedBuilder().setColor(s.color).setTitle(`${o.orderNumber} · ${s.label}`)
      .addFields(
        { name: 'Items', value: o.items.map(i => `${i.title} ×${i.quantity} (${fmt(i.price * i.quantity)})`).join('\n') },
        { name: 'Total', value: `${fmt(o.total)} CAD`, inline: true },
        { name: 'Gift card', value: o.giftCardType, inline: true },
        { name: 'Discord', value: o.discordUserId ? `<@${o.discordUserId}>` : `${o.discord} (not claimed yet)`, inline: true },
        { name: 'Email', value: o.email },
      ).setTimestamp(new Date(o.createdAt));
    if (o.verifiedBy) e.addFields({ name: 'Payment verified by', value: o.verifiedBy, inline: true });
    if (o.deliveredBy) e.addFields({ name: 'Delivered by', value: o.deliveredBy, inline: true });
    return e;
  }

  function buttons(o) {
    const id = a => `${a}:${o.orderNumber}`;
    return new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(id('paid')).setLabel('Mark paid').setStyle(ButtonStyle.Success).setDisabled(o.status !== 'pending'),
      new ButtonBuilder().setCustomId(id('deliver')).setLabel('Deliver').setStyle(ButtonStyle.Primary).setDisabled(o.status !== 'paid'),
      new ButtonBuilder().setCustomId(id('cancel')).setLabel('Cancel order').setStyle(ButtonStyle.Danger).setDisabled(['delivered', 'cancelled'].includes(o.status)),
    );
  }

  const linkText = o => downloadLinks(o).map(l => `• **${l.title}**: ${SITE_URL}${l.url}`).join('\n');

  async function sendDelivery(o, fallbackChannel) {
    const body = `Your XenonShop order **${o.orderNumber}** is ready.\n\n${linkText(o)}\n\nLinks work for ${LINK_DAYS} days. If one expires, ask staff in the server.`;
    try {
      const user = await client.users.fetch(o.discordUserId);
      await user.send(body);
      return 'dm';
    } catch {
      if (fallbackChannel) { await fallbackChannel.send({ content: `<@${o.discordUserId}> ${body}` }); return 'channel'; }
      return 'failed';
    }
  }

  /* ---------- new order announcements ---------- */
  events.on('order:created', async o => {
    if (!ORDERS_CHANNEL_ID) return;
    try {
      const ch = await client.channels.fetch(ORDERS_CHANNEL_ID);
      await ch.send({
        content: STAFF_ROLE_ID ? `<@&${STAFF_ROLE_ID}> new order` : 'New order',
        embeds: [orderEmbed(o)],
        allowedMentions: { roles: STAFF_ROLE_ID ? [STAFF_ROLE_ID] : [] },
      });
    } catch (err) { console.error('[bot] could not announce order:', err.message); }
  });

  /* ---------- interactions ---------- */
  client.on('interactionCreate', async i => {
    try {
      if (i.isChatInputCommand()) return await onCommand(i);
      if (i.isButton()) return await onButton(i);
    } catch (err) {
      console.error('[bot] interaction error:', err);
      const msg = { content: 'Something went wrong. Try again or ping staff.', flags: EPHEMERAL };
      if (i.deferred || i.replied) i.followUp(msg).catch(() => {}); else i.reply(msg).catch(() => {});
    }
  });

  async function onCommand(i) {
    const name = i.commandName;

    if (name === 'products') {
      const e = new EmbedBuilder().setColor(GREEN).setTitle('XenonShop products')
        .setDescription(PRODUCTS.map(p => `**${p.title}**: ${fmt(p.price)} CAD`).join('\n') + `\n\nBuy at ${SITE_URL}`);
      return i.reply({ embeds: [e], flags: EPHEMERAL });
    }

    if (name === 'claim') {
      const o = store.find(i.options.getString('order'));
      if (!o) return i.reply({ content: 'No order with that number. Check it and try again.', flags: EPHEMERAL });
      if (normName(o.discord) !== normName(i.user.username))
        return i.reply({ content: `That order was made for a different Discord username. You are **${i.user.username}**. If you mistyped it at checkout, ask staff for help.`, flags: EPHEMERAL });
      if (o.status === 'cancelled') return i.reply({ content: 'That order was cancelled.', flags: EPHEMERAL });
      if (o.discordUserId && o.discordUserId !== i.user.id) return i.reply({ content: 'That order is already claimed by someone else.', flags: EPHEMERAL });
      if (o.channelId) {
        const existing = await i.guild.channels.fetch(o.channelId).catch(() => null);
        if (existing) return i.reply({ content: `Your ticket is already open: ${existing}`, flags: EPHEMERAL });
      }
      await i.deferReply({ flags: EPHEMERAL });

      const overwrites = [
        { id: i.guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: i.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] },
        { id: client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ManageChannels] },
      ];
      if (STAFF_ROLE_ID) overwrites.push({ id: STAFF_ROLE_ID, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageMessages] });

      const ch = await i.guild.channels.create({
        name: `ticket-${o.orderNumber.toLowerCase()}`, type: ChannelType.GuildText,
        parent: TICKET_CATEGORY_ID || undefined, permissionOverwrites: overwrites,
        topic: `Order ${o.orderNumber} for ${o.discord}`,
      });
      o.discordUserId = i.user.id; o.channelId = ch.id; store.save();

      await ch.send({
        content: `${i} welcome. A staff member will be with you shortly.`,
        embeds: [orderEmbed(o), new EmbedBuilder().setColor(GREY).setTitle('How payment works').setDescription(
          `Pay **${fmt(o.total)} CAD** with a **${o.giftCardType}** gift card.\n` +
          'Send the card details here, in this private ticket, and nowhere else. Staff will check it and mark the order paid, then deliver your download.')],
        components: [buttons(o)],
      });
      return i.editReply(`Your private ticket is open: ${ch}`);
    }

    if (name === 'myorders') {
      const mine = store.all().filter(o => o.discordUserId === i.user.id).slice(-10).reverse();
      if (!mine.length) return i.reply({ content: 'You have no claimed orders. Use `/claim` with your order number first.', flags: EPHEMERAL });
      return i.reply({ flags: EPHEMERAL, content: mine.map(o => `**${o.orderNumber}** · ${STATUS[o.status].label} · ${fmt(o.total)}`).join('\n') });
    }

    // staff-only below
    if (!isStaff(i.member)) return i.reply({ content: 'Staff only.', flags: EPHEMERAL });

    if (name === 'order') {
      const o = store.find(i.options.getString('number'));
      if (!o) return i.reply({ content: 'No such order.', flags: EPHEMERAL });
      return i.reply({ embeds: [orderEmbed(o)], flags: EPHEMERAL });
    }
    if (name === 'orders') {
      const st = i.options.getString('status') || 'pending';
      const list = store.all().filter(o => o.status === st).slice(-20).reverse();
      return i.reply({ flags: EPHEMERAL, content: list.length
        ? `**${STATUS[st].label}** (latest ${list.length})\n` + list.map(o => `${o.orderNumber} · ${o.discord} · ${fmt(o.total)} · ${o.giftCardType}`).join('\n')
        : `No orders with status "${st}".` });
    }
    if (name === 'resend') {
      const o = store.find(i.options.getString('number'));
      if (!o || o.status !== 'delivered') return i.reply({ content: 'That order is not delivered.', flags: EPHEMERAL });
      await i.deferReply({ flags: EPHEMERAL });
      const ch = o.channelId ? await client.channels.fetch(o.channelId).catch(() => null) : null;
      const how = o.discordUserId ? await sendDelivery(o, ch) : 'failed';
      return i.editReply(how === 'failed' ? 'Could not reach the customer. Order is not claimed in Discord.' : `Links sent (${how}).`);
    }
  }

  async function onButton(i) {
    const [action, number] = i.customId.split(':');
    if (!['paid', 'deliver', 'cancel'].includes(action)) return;
    if (!isStaff(i.member)) return i.reply({ content: 'Only staff can use these buttons.', flags: EPHEMERAL });
    const o = store.find(number);
    if (!o) return i.reply({ content: 'Order not found.', flags: EPHEMERAL });
    const who = i.user.tag || i.user.username;

    let r;
    if (action === 'paid') r = markPaid(o, who);
    if (action === 'deliver') r = deliver(o, who);
    if (action === 'cancel') r = cancel(o, who);
    if (!r.ok) return i.reply({ content: r.error, flags: EPHEMERAL });

    await i.update({ embeds: [orderEmbed(o), ...i.message.embeds.slice(1)], components: [buttons(o)] });

    if (action === 'deliver') {
      if (!o.discordUserId) return i.followUp({ content: 'Delivered, but the customer has not claimed the order, so no DM was sent. Use `/resend` after they claim it.', flags: EPHEMERAL });
      const how = await sendDelivery(o, i.channel);
      await i.followUp({ content: how === 'dm' ? 'Download links sent by DM.' : how === 'channel' ? 'DMs are closed, so the links were posted in this ticket.' : 'Could not send the links.', flags: EPHEMERAL });
    }
    if (action === 'paid') await i.channel.send(`Payment verified by **${who}**. Delivery is next.`);
    if (action === 'cancel') await i.channel.send(`Order cancelled by **${who}**.`);
  }

  /* ---------- start ---------- */
  client.once(Events.ClientReady, async () => {
    console.log(`[bot] logged in as ${client.user.tag}`);
    try {
      const rest = new REST().setToken(DISCORD_TOKEN);
      const appId = DISCORD_CLIENT_ID || client.user.id;
      const route = DISCORD_GUILD_ID ? Routes.applicationGuildCommands(appId, DISCORD_GUILD_ID) : Routes.applicationCommands(appId);
      await rest.put(route, { body: commands });
      console.log(`[bot] registered ${commands.length} slash commands`);
    } catch (err) { console.error('[bot] command registration failed:', err.message); }
  });
  client.login(DISCORD_TOKEN).catch(err => console.error('[bot] login failed:', err.message));
};
