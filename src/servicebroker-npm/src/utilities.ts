import { Channel } from 'nerdbank-streams'
import { ConnectionOptions, Message, MessageConnection, MessageReader, MessageStrategy } from 'vscode-jsonrpc'
import assert from 'assert'
import { registerReleaseMarshaledObjectCallback } from './jsonRpc/MarshalableObject'

/**
 * Creates a message connection over a stream, applying the given connection options.
 * @returns The message connection and the message reader it reads from.
 */
export type MessageConnectionFactory = (
	stream: NodeJS.ReadableStream & NodeJS.WritableStream,
	options?: ConnectionOptions
) => { connection: MessageConnection; reader: MessageReader }

/**
 * Constructs a message connection to a given pipe
 * @remarks The connection is disposed after its message reader closes (at the end of the readable side, or when a duplex closes)
 * and any messages already received have been dispatched.
 * If the connection is not listening when a duplex closes, it is disposed without waiting for its reader.
 * A channel's connection is also disposed as soon as the channel completes, since a completed channel delivers no further content.
 * Disposing the connection also ends the writable side of a duplex, or disposes a channel.
 * @param pipe The channel or duplex to use for communicating
 * @param connectionFactory Creates the message connection over a stream, applying the given connection options.
 */
export function constructMessageConnection(pipe: Channel | NodeJS.ReadWriteStream, connectionFactory: MessageConnectionFactory): MessageConnection {
	assert(pipe)

	const isDuplex = isReadWriteStream(pipe)
	const dispatchTracker = new MessageDispatchTracker()
	const { connection: rpc, reader } = connectionFactory(isDuplex ? pipe : pipe.stream, { messageStrategy: dispatchTracker })
	const disposeWhenDrained = () => dispatchTracker.whenDrained(() => rpc.dispose())

	// The reader closes only after delivering every message it read, so dispose from its close rather than from
	// transport or writer closure, either of which can precede the delivery of the final messages.
	let listening = false
	let readerClosed = false
	const listen = rpc.listen.bind(rpc)
	rpc.listen = () => {
		listen()
		listening = true
	}
	reader.onClose(() => {
		readerClosed = true
		if (isDuplex) {
			pipe.end()
		}

		disposeWhenDrained()
	})
	if (isDuplex) {
		const onTransportClosed = () => {
			// A listening reader closes once the duplex closes, after delivering the messages it has read.
			if (!listening || readerClosed) {
				disposeWhenDrained()
			}
		}

		pipe.once('close', onTransportClosed)
		rpc.onClose(() => pipe.end())
		rpc.onDispose(() => {
			pipe.off('close', onTransportClosed)
			pipe.end()
		})
	} else {
		const dispose = () => rpc.dispose()
		pipe.completion.then(dispose, dispose)
		rpc.onDispose(() => pipe.dispose())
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
