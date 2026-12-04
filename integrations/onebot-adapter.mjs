import { createKnowledgeClient } from './knowledge-client.mjs';
import { createPrivateKnowledgeTools, KnowledgeAccessError } from './private-tools.mjs';

/**
 * Input MUST be an event already authenticated by the installed OneBot adapter.
 * This module does not authenticate a webhook, verify a signature, or read chat text.
 * Never expose this function itself as a model tool or an unauthenticated HTTP route.
 */
export function contextFromVerifiedOneBotEvent(event) {
  if (!event || event.post_type !== 'message' || event.message_type !== 'private' ||
      event.group_id != null || event.anonymous != null ||
      (event.sender?.user_id != null && String(event.sender.user_id) !== String(event.user_id))) {
    throw new KnowledgeAccessError();
  }
  return Object.freeze({
    channel: 'qq',
    conversationType: 'private',
    actorId: event.user_id,
    transportVerified: true,
  });
}

/** A reusable host integration boundary; adapt tool registration to the real DSH API. */
export function createOneBotKnowledgeAdapter({ ownerId, serviceUrl, apiToken, clientOptions = {} } = {}) {
  if (ownerId == null || ownerId === '') throw new TypeError('必须从服务端配置提供 ownerId。');
  const client = createKnowledgeClient({ ...clientOptions, baseUrl: serviceUrl || 'http://127.0.0.1:3197', apiToken });
  return Object.freeze({
    toolsForVerifiedEvent(event) {
      try {
        return createPrivateKnowledgeTools({ client, ownerId, trustedContext: contextFromVerifiedOneBotEvent(event) });
      } catch (error) {
        if (error instanceof KnowledgeAccessError) return Object.freeze([]);
        throw error;
      }
    },
  });
}
