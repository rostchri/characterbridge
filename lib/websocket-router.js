/**
 * websocket-router.js — CharacterBridge: WebSocket Packet Router
 * Copyright (c) 2026 Senjin the Dragon (upstream).
 * Ported to ESM for characterbridge by Christian Rost.
 * Licensed under the MIT License.
 *
 * Pure-ish packet router used by websocket.js. It centralises per-packet
 * behavior so flow tests can run with mocked frontends and state.
 *
 * All Discord-specific handling (activity, autocomplete, ringbuffer) has been
 * removed. The router is generic: it speaks the ST extension wire protocol and
 * fans out to whatever frontends are registered via frontend-manager.js.
 * @module websocket-router
 */

/**
 * Handle a single packet from the SillyTavern extension.
 *
 * All mutable state (sets, maps, callback refs) is passed via deps so that
 * the function is fully testable without module-level side effects.
 *
 * @param {object} data - Parsed JSON packet from the ST extension
 * @param {object} deps - Injected dependencies
 * @param {import('ws').WebSocket} deps.ws - WebSocket connection to ST
 * @param {Function} deps.fanout - fanout(conversationId, fnName, ...args) → Promise<string[]>
 * @param {Function} deps.getRoutes - getRoutes(conversationId) → string[]
 * @param {Function} deps.getFrontend - getFrontend(platform) → object|undefined
 * @param {Function} deps.parseRoute - parseRoute(route) → { platform, nativeChatId }
 * @param {Set<string>} deps.streamHandled - Set of conversationIds where stream_end was sent
 * @param {Set<string>} deps.streamReceived - Set of conversationIds that received stream_chunk
 * @param {object} deps.pendingImageMessages - Map requestId → true for in-flight image placeholders
 * @param {Set<string>} deps.cancelledImageRequests - Cancelled image requestIds
 * @param {Set<string>} deps.timedOutImageRequests - Timed-out image requestIds
 * @param {Function} deps.setPersonaForUser - (platform, userId, personaName) → void
 * @param {Function} deps.setCurrentPersonaName - (name: string|null) → void
 * @param {Function} deps.setCrossRelayEnabled - (enabled: boolean) → void
 * @param {Function} deps.log - log(level, msg) → void
 * @returns {Promise<void>}
 */
export async function handleBridgePacket(data, deps) {
  const {
    ws,
    fanout,
    getRoutes,
    getFrontend,
    parseRoute,
    streamHandled,
    streamReceived,
    pendingImageMessages,
    cancelledImageRequests,
    timedOutImageRequests,
    setPersonaForUser,
    setCurrentPersonaName,
    setCrossRelayEnabled,
    log,
  } = deps;

  // --- Stateless packets (no chatId required) -------------------------------

  if (data.type === 'heartbeat') {
    ws.send(JSON.stringify({ type: 'heartbeat' }));
    return;
  }

  if (data.type === 'client_info') {
    if (data.personaName) setCurrentPersonaName(String(data.personaName));
    if (data.crossPlatformRelay !== undefined) setCrossRelayEnabled(data.crossPlatformRelay);
    return;
  }

  // --- All remaining packets require a chatId ------------------------------

  const conversationId = data.chatId;
  if (!conversationId) return;

  switch (data.type) {
    case 'typing_action':
      await fanout(conversationId, 'sendTyping');
      break;

    case 'image_placeholder':
      pendingImageMessages[data.requestId || conversationId] = true;
      await fanout(
        conversationId,
        'sendImagePlaceholder',
        data?.text || 'Generating image…',
      );
      break;

    case 'generate_image_result': {
      const key = data.requestId || conversationId;
      delete pendingImageMessages[key];

      if (cancelledImageRequests.has(key)) {
        // User explicitly cancelled — silently discard the late arrival.
        cancelledImageRequests.delete(key);
        break;
      }

      if (timedOutImageRequests.has(key)) {
        // Image arrived after the bridge gave up waiting — send it with a note.
        timedOutImageRequests.delete(key);
        if (data.image) {
          await fanout(conversationId, 'sendText', '[Image arrived late — consider raising imagePlaceholderTimeoutMs]');
          await fanout(conversationId, 'sendImages', [data.image], null);
        }
        break;
      }

      // Use sendGeneratedImage rather than sendImages so each platform's plugin
      // can delete its own placeholder before posting the real image. Plugins
      // that have no placeholder concept should alias sendGeneratedImage to sendImages.
      if (data.image) await fanout(conversationId, 'sendGeneratedImage', [data.image], null);
      break;
    }

    case 'generate_image_error': {
      const key = data.requestId || conversationId;
      delete pendingImageMessages[key];

      if (data.reason === 'cancelled') {
        cancelledImageRequests.add(key);
        // Self-expiring after 30 minutes; unref() so Node exits cleanly in tests.
        setTimeout(() => cancelledImageRequests.delete(key), 30 * 60 * 1000).unref();
      } else if (data.reason === 'timed_out') {
        timedOutImageRequests.add(key);
        setTimeout(() => timedOutImageRequests.delete(key), 30 * 60 * 1000).unref();
      }

      await fanout(conversationId, 'sendText', data.text || 'Image generation failed.');
      break;
    }

    case 'stream_chunk': {
      const streamId = data.streamId || conversationId;
      streamReceived.add(conversationId);
      await fanout(conversationId, 'streamChunk', {
        streamId,
        text: data.text || '',
        characterName: data.characterName || null,
      });
      break;
    }

    case 'stream_end': {
      const streamId = data.streamId || conversationId;
      // Keep null as null so frontends can fall back to pendingText
      // (the last streamed token) when the chat array hasn't flushed yet.
      // Converting null → "" here would break that fallback.
      const finalText = data.finalText ?? null;

      const streamPayload = {
        streamId,
        finalText,
        characterName: data.characterName || null,
      };

      const streamedRoutes = new Set(
        await fanout(conversationId, 'streamEnd', streamPayload),
      );

      if (finalText?.trim()) {
        const text = data.characterName
          ? `**${data.characterName}**\n${finalText}`
          : finalText;

        for (const route of getRoutes(conversationId)) {
          if (streamedRoutes.has(route)) continue;
          const { platform, nativeChatId } = parseRoute(route);
          const frontend = getFrontend(platform);
          if (!frontend?.sendText) continue;
          await frontend.sendText(nativeChatId, text);
        }
      }

      streamHandled.add(conversationId);
      setTimeout(() => streamHandled.delete(conversationId), 10_000);
      break;
    }

    case 'ai_reply': {
      if (streamReceived.has(conversationId) || streamHandled.has(conversationId)) {
        streamHandled.delete(conversationId);
        streamReceived.delete(conversationId);
        break;
      }

      const messages =
        data?.messages || (data?.text ? [{ name: '', text: data.text }] : []);
      for (const msg of messages.filter((m) => m?.text?.trim())) {
        const text = msg.name
          ? `**${msg.name}**\n${msg.text.trim()}`
          : msg.text.trim();
        await fanout(conversationId, 'sendText', text);
      }
      break;
    }

    case 'error_message':
    case 'intro_message':
      if (data?.text?.trim()) await fanout(conversationId, 'sendText', data.text.trim());
      break;

    case 'recap_message':
      await fanout(
        conversationId,
        'sendRecap',
        data.entries || [],
        data.userId || null,
        data.userLocale || null,
      );
      break;

    case 'save_user_persona': {
      setPersonaForUser(
        data.platform || 'generic',
        data.userId || '',
        data.personaName ?? null,
      );
      break;
    }

    case 'messages_deleted': {
      const count = Math.max(1, parseInt(data.count) || 1);
      const deleteMode = data.deleteMode === 'ai_only' ? 'ai_only' : 'any';
      await fanout(conversationId, 'deleteRoleplayMessages', count, deleteMode);
      break;
    }

    case 'send_images':
      await fanout(
        conversationId,
        'sendImages',
        (data.images || []).filter(Boolean),
        data.caption || null,
      );
      break;

    case 'expression_update': {
      const expression = (data.expression || '').trim().toLowerCase();
      const ownerName = data.ownerName || null;
      await fanout(
        conversationId,
        'sendExpression',
        expression,
        data.image || null,
        ownerName,
        data.userLocale || null,
      );
      break;
    }

    default:
      log('warn', `[Bridge] Unknown message type: ${data.type}`);
  }
}
