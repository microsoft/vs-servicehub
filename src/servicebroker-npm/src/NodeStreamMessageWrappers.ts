import type { Writable } from 'stream'
import { Disposable, MessageReaderOptions, MessageWriterOptions, RAL, ReadableStreamMessageReader, WriteableStreamMessageWriter } from 'vscode-jsonrpc'

// https://github.com/microsoft/vscode-languageserver-node/blob/4d7d8f4229a539f36bc28c634470539bcda8b362/jsonrpc/src/node/main.ts#L157-L161
export class NodeStreamMessageReader extends ReadableStreamMessageReader {
	private readonly wrapper: ReadableStreamWrapper

	public constructor(readable: NodeJS.ReadableStream, encoding?: RAL.MessageBufferEncoding | MessageReaderOptions) {
		const wrapper = new ReadableStreamWrapper(readable)
		super(wrapper, encoding)
		this.wrapper = wrapper
	}

	/**
	 * Disposes the reader and removes the listeners it added to the stream.
	 * @remarks The base reader discards its stream subscriptions, so they are released here.
	 */
	public dispose(): void {
		super.dispose()
		this.wrapper.dispose()
	}

	/**
	 * Fires the close event after any messages already read from the stream have been decoded and delivered.
	 * @remarks The base reader decodes messages asynchronously, serialized by a private semaphore,
	 * but fires close as soon as the stream closes. Queueing close behind that semaphore ensures
	 * messages received just before the end of the stream are delivered before the reader reports closure,
	 * as BE32MessageReader does.
	 */
	protected fireClose(): void {
		const readSemaphore = (this as unknown as { readSemaphore?: { lock(thunk: () => void): Promise<void> } }).readSemaphore
		if (typeof readSemaphore?.lock === 'function') {
			readSemaphore.lock(() => super.fireClose()).catch(error => this.fireError(error))
		} else {
			super.fireClose()
		}
	}
}

// https://github.com/microsoft/vscode-languageserver-node/blob/4d7d8f4229a539f36bc28c634470539bcda8b362/jsonrpc/src/node/main.ts#L163-L167
export class NodeStreamMessageWriter extends WriteableStreamMessageWriter {
	private readonly wrapper: WritableStreamWrapper

	public constructor(writable: NodeJS.WritableStream, options?: RAL.MessageBufferEncoding | MessageWriterOptions) {
		const wrapper = new WritableStreamWrapper(writable)
		super(wrapper, options)
		this.wrapper = wrapper
	}

	/**
	 * Disposes the writer and removes the listeners it added to the stream.
	 * @remarks The base writer discards its stream subscriptions, so they are released here.
	 */
	public dispose(): void {
		super.dispose()
		this.wrapper.dispose()
	}
}

/** Tracks the listeners a stream wrapper adds to its stream so they can all be removed. */
abstract class StreamListenerTracker {
	private readonly subscriptions = new Set<Disposable>()
	private readonly streams = new Set<NodeJS.EventEmitter>()

	/**
	 * Removes every listener still attached to the stream.
	 * @remarks Writes already in progress, or the shutdown that follows ending the stream, can still fail after disposal.
	 * The stream keeps an error handler until it closes so that such failures don't become unhandled error events.
	 */
	public dispose(): void {
		for (const subscription of [...this.subscriptions]) {
			subscription.dispose()
		}

		for (const stream of this.streams) {
			ignoreErrorsUntilClosed(stream)
		}
	}

	/**
	 * Adds listeners to the stream, returning a subscription that removes them.
	 * @param stream The stream to listen to.
	 * @param events The events to listen for.
	 * @param listener The listener to add.
	 */
	protected listen(stream: NodeJS.EventEmitter, events: string[], listener: (...args: any[]) => void): Disposable {
		this.streams.add(stream)
		for (const event of events) {
			stream.on(event, listener)
		}

		const subscription = Disposable.create(() => {
			this.subscriptions.delete(subscription)
			for (const event of events) {
				stream.off(event, listener)
			}
		})
		this.subscriptions.add(subscription)
		return subscription
	}
}

const streamsIgnoringErrors = new WeakSet<NodeJS.EventEmitter>()

/**
 * Handles error events on a stream until it closes.
 * @param stream The stream whose errors should be ignored.
 */
function ignoreErrorsUntilClosed(stream: NodeJS.EventEmitter): void {
	// A stream reports itself as closed before it emits its queued 'error' and 'close' events,
	// so only a stream that has already emitted 'close' needs no handler.
	const closeEmitted = hasEmittedClose(stream)
	if (closeEmitted || streamsIgnoringErrors.has(stream)) {
		return
	}

	streamsIgnoringErrors.add(stream)
	const ignoreError = () => {}
	const stopIgnoringErrors = () => {
		streamsIgnoringErrors.delete(stream)
		stream.off('error', ignoreError)
		stream.off('close', stopIgnoringErrors)
	}
	stream.on('error', ignoreError)
	stream.once('close', stopIgnoringErrors)

	if (closeEmitted === undefined && (stream as Partial<Pick<Writable, 'closed'>>).closed) {
		// We can't tell whether 'close' was already emitted. Errors from shutdown are emitted on the
		// next tick, before any immediate runs, so handle them until then.
		setImmediate(stopIgnoringErrors)
	}
}

/**
 * Determines whether a stream has emitted its 'close' event.
 * @param stream The stream to check.
 * @returns Whether the stream emitted 'close', or `undefined` if the stream doesn't expose this state.
 */
function hasEmittedClose(stream: NodeJS.EventEmitter): boolean | undefined {
	const states = stream as { _readableState?: { closeEmitted?: unknown }; _writableState?: { closeEmitted?: unknown } }
	const flags = [states._readableState?.closeEmitted, states._writableState?.closeEmitted].filter((flag): flag is boolean => typeof flag === 'boolean')
	return flags.length > 0 ? flags.some(flag => flag) : undefined
}

// https://github.com/microsoft/vscode-languageserver-node/blob/4d7d8f4229a539f36bc28c634470539bcda8b362/jsonrpc/src/node/ril.ts#L48-L72
class ReadableStreamWrapper extends StreamListenerTracker implements RAL.ReadableStream {
	constructor(private stream: NodeJS.ReadableStream) {
		super()
	}

	public onClose(listener: () => void): Disposable {
		// A half-open duplex can end its readable side without emitting 'close' until the local side also ends,
		// so treat the end of the readable side as closing the reader, as BE32MessageReader does.
		let closed = false
		const onceListener = () => {
			if (!closed) {
				closed = true
				listener()
			}
		}
		return this.listen(this.stream, ['end', 'close'], onceListener)
	}

	public onError(listener: (error: any) => void): Disposable {
		return this.listen(this.stream, ['error'], listener)
	}

	public onEnd(listener: () => void): Disposable {
		return this.listen(this.stream, ['end'], listener)
	}

	public onData(listener: (data: Uint8Array) => void): Disposable {
		return this.listen(this.stream, ['data'], listener)
	}
}

// https://github.com/microsoft/vscode-languageserver-node/blob/4d7d8f4229a539f36bc28c634470539bcda8b362/jsonrpc/src/node/ril.ts#L74-L114
class WritableStreamWrapper extends StreamListenerTracker implements RAL.WritableStream {
	constructor(private stream: NodeJS.WritableStream) {
		super()
	}

	public onClose(listener: () => void): Disposable {
		return this.listen(this.stream, ['close'], listener)
	}

	public onError(listener: (error: any) => void): Disposable {
		return this.listen(this.stream, ['error'], listener)
	}

	public onEnd(listener: () => void): Disposable {
		return this.listen(this.stream, ['end'], listener)
	}

	public write(data: Uint8Array | string, encoding?: RAL.MessageBufferEncoding): Promise<void> {
		const { writableEnded, destroyed } = this.stream as Partial<Pick<Writable, 'writableEnded' | 'destroyed'>>
		if (writableEnded || destroyed) {
			// Writing would emit an error event, which may have no listener once the writer is disposed.
			return Promise.reject(new Error('Cannot write to a stream that has ended.'))
		}

		return new Promise((resolve, reject) => {
			const callback = (error: Error | undefined | null) => {
				if (error === undefined || error === null) {
					resolve()
				} else {
					reject(error)
				}
			}
			if (typeof data === 'string') {
				this.stream.write(data, encoding, callback)
			} else {
				this.stream.write(data, callback)
			}
		})
	}

	public end(): void {
		this.stream.end()
	}
}
