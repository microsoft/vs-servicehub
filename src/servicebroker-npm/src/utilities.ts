import { Channel } from 'nerdbank-streams'
import { ConnectionOptions, Message, MessageConnection, MessageStrategy } from 'vscode-jsonrpc'
import assert from 'assert'
import { registerReleaseMarshaledObjectCallback } from './jsonRpc/MarshalableObject'

/**
 * Constructs a message connection to a given pipe
 * @remarks For a duplex stream, the connection is disposed when its message reader closes (at the end of the readable side)
 * or when the transport closes, after any messages already received have been dispatched.
 * Disposing the connection also ends the writable side.
 * @param pipe The channel or duplex to use for communicating
 * @param connectionFactory Creates the message connection over a stream, applying the given connection options.
 */
export function constructMessageConnection(
	pipe: Channel | NodeJS.ReadWriteStream,
	connectionFactory: (stream: NodeJS.ReadableStream & NodeJS.WritableStream, options?: ConnectionOptions) => MessageConnection
): MessageConnection {
	assert(pipe)

	let rpc: MessageConnection
	if (isReadWriteStream(pipe)) {
		const dispatchTracker = new MessageDispatchTracker()
		rpc = connectionFactory(pipe, { messageStrategy: dispatchTracker })
		const disposeWhenDrained = () => dispatchTracker.whenDrained(() => rpc.dispose())
		pipe.once('close', disposeWhenDrained)
		rpc.onClose(() => {
			pipe.end()
			disposeWhenDrained()
		})
		rpc.onDispose(() => {
			pipe.off('close', disposeWhenDrained)
			pipe.end()
		})
	} else {
		rpc = connectionFactory(pipe.stream)
		pipe.completion.then(() => {
			rpc?.dispose()
		})
		rpc.onDispose(() => pipe.dispose())
		rpc.onClose(() => pipe.dispose())
	}

	registerReleaseMarshaledObjectCallback(rpc)

	return rpc
}

/**
 * Observes dispatch of received messages so that disposal can wait until messages already queued by the connection are handled.
 * @remarks vscode-jsonrpc queues each received message and dispatches it from a later `setImmediate` callback,
 * scheduling the next dispatch as each message is handled. Disposing the connection discards that queue
 * and rejects pending requests, which would lose responses that arrived just before the stream ended.
 */
class MessageDispatchTracker implements MessageStrategy {
	private dispatchedSinceLastCheck = false
	private drainedCallback?: () => void

	/** @inheritdoc */
	public handleMessage(message: Message, next: (message: Message) => void | Promise<void>): void | Promise<void> {
		this.dispatchedSinceLastCheck = true
		return next(message)
	}

	/**
	 * Invokes a callback once no further received messages remain to be dispatched.
	 * @param callback The callback to invoke. Only the first callback registered is used.
	 */
	public whenDrained(callback: () => void): void {
		if (this.drainedCallback) {
			return
		}

		this.drainedCallback = callback
		this.scheduleCheck()
	}

	private scheduleCheck(): void {
		setImmediate(() => {
			if (this.dispatchedSinceLastCheck) {
				// The dispatch of any further queued message has already been scheduled ahead of the next check.
				this.dispatchedSinceLastCheck = false
				this.scheduleCheck()
			} else {
				this.drainedCallback?.()
			}
		})
	}
}

export function isReadWriteStream(object: any): object is NodeJS.ReadWriteStream {
	return object && 'unshift' in object
}

export function clone<T extends object>(obj: T): T {
	var copy = obj.constructor()
	for (var attr in obj) {
		if (obj.hasOwnProperty(attr)) {
			copy[attr] = obj[attr]
		}
	}
	return copy
}

export function isChannel(object: any): object is Channel {
	return object && 'stream' in object && 'acceptance' in object && 'completion' in object && 'dispose' in object
}
