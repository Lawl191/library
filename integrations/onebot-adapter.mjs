import { createKnowledgeClient } from './knowledge-client.mjs';
import { createPrivateKnowledgeTools, KnowledgeAccessError } from './private-tools.mjs';

function dataObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
    Reflect.ownKeys(value).every(key => typeof key === 'string' &&
      Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value'));
}

function qqIdentity(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  return typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) ? value : null;
}

/**
 * Input MUST be an event already authenticated by the installed OneBot adapter.
 * This module does not authenticate a webhook, verify a signature, or read chat text.
 * Never expose this function itself as a model tool or an unauthenticated HTTP route.
 */
export function contextFromVerifiedOneBotEvent(event) {
  if (!dataObject(event) || !['post_type', 'message_type', 'user_id'].every(key => Object.hasOwn(event, key)) || event.post_type !== 'message' || event.message_type !== 'private' ||
      event.group_id != null || event.anonymous != null ||
      !qqIdentity(event.user_id) || (event.sender != null && (!dataObject(event.sender) ||
        (event.sender.user_id != null && qqIdentity(event.sender.user_id) !== qqIdentity(event.user_id))))) {
    throw new KnowledgeAccessError();
  }
  return Object.freeze({
    channel: 'qq',
    conversationType: 'private',
    actorId: qqIdentity(event.user_id),
    transportVerified: true,
  });
}

/** A reusable host integration boundary; adapt tool registration to the real DSH API. */
export function createOneBotKnowledgeAdapter({ ownerId, serviceUrl, apiToken, clientOptions = {} } = {}) {
  if (!qqIdentity(ownerId)) throw new TypeError('必须从服务端配置提供有效的 QQ ownerId。');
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
