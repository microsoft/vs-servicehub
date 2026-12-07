import { Channel } from 'nerdbank-streams'
import { MessageConnection } from 'vscode-jsonrpc'
import assert from 'assert'
import { registerReleaseMarshaledObjectCallback } from './jsonRpc/MarshalableObject'

/**
 * Constructs a message connection to a given pipe
 * @remarks The connection is disposed when the readable side ends or the transport closes.
 * Disposing the connection also ends the writable side.
 * @param pipe The channel or duplex to use for communicating
 */
export function constructMessageConnection(
	pipe: Channel | NodeJS.ReadWriteStream,
	connectionFactory: (stream: NodeJS.ReadableStream & NodeJS.WritableStream) => MessageConnection
): MessageConnection {
	assert(pipe)

	let rpc: MessageConnection
	if (isReadWriteStream(pipe)) {
		rpc = connectionFactory(pipe)
		const disposeRpc = () => rpc.dispose()
		// A half-open duplex can end its readable side without ever emitting 'close'.
		pipe.once('end', disposeRpc)
		pipe.once('close', disposeRpc)
		rpc.onDispose(() => {
			pipe.off('end', disposeRpc)
			pipe.off('close', disposeRpc)
			pipe.end()
		})
		rpc.onClose(() => pipe.end())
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
