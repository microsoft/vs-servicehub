import assert from 'assert'
import CancellationToken from 'cancellationtoken'
import { once } from 'events'
import { FullDuplexStream } from 'nerdbank-streams'
import {
	IDisposable,
	IRemoteServiceBroker,
	ServiceMoniker,
	ServiceJsonRpcDescriptor,
	ServiceBrokerClientMetadata,
	Formatters,
	MessageDelimiters,
	RemoteServiceConnections,
	MarshaledObjectLifetime,
	RpcMarshalable,
} from '../src'
import { Calculator } from './testAssets/calculatorService'
import { IAppleTreeService, ApplePickedEventArgs, ICalculatorService, ICallMeBackClient, ICallMeBackService, IWaitToBeCanceled } from './testAssets/interfaces'
import { TestRemoteServiceBroker } from './testAssets/testRemoteServiceBroker'
import { appleTreeDescriptor, calcDescriptorUtf8Http, callBackDescriptor, cancellationWaiter } from './testAssets/testUtilities'
import { CallMeBackService } from './testAssets/callMeBackService'
import { CallMeBackClient } from './testAssets/callMeBackClient'
import { WaitToBeCanceledService } from './testAssets/waitToBeCanceledService'
import { AppleTree } from './testAssets/appleTreeService'

describe('ServiceJsonRpcDescriptor', function () {
	it('Should set properties provided in constructor', function () {
		const info = new ServiceJsonRpcDescriptor(calcDescriptorUtf8Http.moniker, Formatters.Utf8, MessageDelimiters.HttpLikeHeaders)
		assert.strictEqual(info.moniker, calcDescriptorUtf8Http.moniker, 'Should set moniker from constructor')
		assert.strictEqual(info.formatter, Formatters.Utf8, 'Should set formatter from the constructor')
		assert.strictEqual(info.messageDelimiter, MessageDelimiters.HttpLikeHeaders, 'Should set message delimiter from constructor')
	})

	it('Should return use the same protocol', function () {
		assert.strictEqual(calcDescriptorUtf8Http.protocol, 'json-rpc', 'Should have protocol set to json-rpc by default')
	})

	describe('proxies', () => {
		let rpc: ICalculatorService & IDisposable

		beforeEach(() => {
			const pipes = FullDuplexStream.CreatePair()
			calcDescriptorUtf8Http.constructRpc(new Calculator(), pipes.first)
			rpc = calcDescriptorUtf8Http.constructRpc<ICalculatorService>(pipes.second)
		})

		it('can make calls with 2 args', async function () {
			let result: number = await rpc.add(3, 5)
			assert.strictEqual(result, 8, 'Should be able to construct RPC and make request')

			result = await rpc.add(3, 5, CancellationToken.CONTINUE)
			assert.strictEqual(result, 8, 'Should be able to construct RPC and make request')

			rpc.dispose()
		})

		it('can make calls with 1 arg', async function () {
			let result: number = await rpc.add5(3)
			assert.strictEqual(result, 8, 'Should be able to construct RPC and make request')

			result = await rpc.add5(3, CancellationToken.CONTINUE)
			assert.strictEqual(result, 8, 'Should be able to construct RPC and make request')
			rpc.dispose()
		})

		it('reject extra undefined args', async function () {
			assert.rejects(async () => await rpc.add5(undefined as any, CancellationToken.CONTINUE))
			rpc.dispose()
		})

		it('can receive notifications', async function () {
			const pipes = FullDuplexStream.CreatePair()
			const server = new AppleTree()
			appleTreeDescriptor.constructRpc(server, pipes.first)
			const rpc = appleTreeDescriptor.constructRpc<IAppleTreeService>(pipes.second)

			const receivedPickedArgsPromise = new Promise<ApplePickedEventArgs>(resolve => rpc.once('picked', args => resolve(args)))
			await rpc.pick({ color: 'green', weight: 5 })
			const receivedPickedArgs = await receivedPickedArgsPromise
			assert.strictEqual(receivedPickedArgs.color, 'green')
			assert.strictEqual(receivedPickedArgs.weight, 5)

			const receivedGrownArgsPromise = new Promise<{ seeds: number; weight: number }>(resolve =>
				rpc.on('grown', (seeds, weight) => resolve({ seeds, weight }))
			)
			await rpc.grow(8, 5)
			const receivedGrownArgs = await receivedGrownArgsPromise
			assert.strictEqual(receivedGrownArgs.seeds, 8)
			assert.strictEqual(receivedGrownArgs.weight, 5)
		})
	})

	it('propagates CancellationToken args', async function () {
		const pipes = FullDuplexStream.CreatePair()
		const server = new WaitToBeCanceledService()
		cancellationWaiter.constructRpc(server, pipes.first)
		const rpc = cancellationWaiter.constructRpc<IWaitToBeCanceled>(pipes.second)
		const cts = CancellationToken.create()
		const rpcCall = rpc.waitForCancellation(cts.token)
		await server.methodReached
		cts.cancel()
		await rpcCall
	})

	describe('client RPC targets', () => {
		let proxyToService: ICallMeBackService & IDisposable
		let clientTarget: CallMeBackClient
		beforeEach(() => {
			const pipes = FullDuplexStream.CreatePair()

			// Set up server objects first so we can't accidentally consume direct client objects.
			// Do it within a code block so the client can't accidentally use server objects directly either.
			{
				const serverConnection = callBackDescriptor.constructRpcConnection(pipes.first)
				const proxyToClient = serverConnection.constructRpcClient<ICallMeBackClient>()
				const serverTarget = new CallMeBackService(proxyToClient)
				serverConnection.addLocalRpcTarget(serverTarget)
				serverConnection.startListening()
			}

			// Set up client objects.
			{
				const clientConnection = callBackDescriptor.constructRpcConnection(pipes.second)
				proxyToService = clientConnection.constructRpcClient<ICallMeBackService>()
				clientTarget = new CallMeBackClient()
				clientConnection.addLocalRpcTarget(clientTarget)
				clientConnection.startListening()
			}
		})

		it('can be invoked', async () => {
			const msg = 'my message'
			await proxyToService.callMeBack(msg)
			expect(clientTarget.lastMessage).toEqual(msg)
		})
	})

	it('Should close connections when disposed', function () {
		const pipes = FullDuplexStream.CreatePair()
		calcDescriptorUtf8Http.constructRpc(new Calculator(), pipes.first)
		const connection = calcDescriptorUtf8Http.constructRpc(pipes.second)
		connection.dispose()
		const readFromPipe = pipes.first.read()
		assert(!readFromPipe, 'Should not read anything from pipe once service is disposed')
	})

	it.each(['remote stream ends', 'client proxy is disposed'])('disposes local RPC targets when %s', async reason => {
		const pipes = FullDuplexStream.CreatePair()
		const initialEndListenerCount = pipes.first.listenerCount('end')
		const serverConnection = calcDescriptorUtf8Http.constructRpcConnection(pipes.first)
		const disposeTarget = jest.fn()
		const disposeConnection = jest.fn()
		serverConnection.addLocalRpcTarget({ dispose: disposeTarget })
		serverConnection.messageConnection.onDispose(disposeConnection)
		serverConnection.startListening()
		const clientConnection = calcDescriptorUtf8Http.constructRpcConnection(pipes.second)
		const proxy = clientConnection.constructRpcClient<ICalculatorService>()
		clientConnection.startListening()

		try {
			const remoteEnded = once(pipes.first, 'end')
			if (reason === 'remote stream ends') {
				pipes.second.end()
			} else {
				proxy.dispose()
			}

			await remoteEnded
			await new Promise<void>(resolve => setImmediate(resolve))

			expect(disposeTarget).toHaveBeenCalledTimes(1)
			expect(disposeConnection).toHaveBeenCalledTimes(1)
			expect(pipes.first.writableEnded).toBe(true)
			expect(pipes.first.listenerCount('end')).toBe(initialEndListenerCount)
		} finally {
			serverConnection.dispose()
			clientConnection.dispose()
			pipes.first.destroy()
			pipes.second.destroy()
		}
	})

	it('removes stream lifetime listeners when disposed before EOF', () => {
		const pipes = FullDuplexStream.CreatePair()
		const initialEndListenerCount = pipes.first.listenerCount('end')
		const connection = calcDescriptorUtf8Http.constructRpcConnection(pipes.first)
		const lifetimeListener = pipes.first.listeners('end')[initialEndListenerCount]
		expect(pipes.first.listeners('close')).toContain(lifetimeListener)

		connection.dispose()

		expect(pipes.first.listenerCount('end')).toBe(initialEndListenerCount)
		expect(pipes.first.listeners('close')).not.toContain(lifetimeListener)
		pipes.first.destroy()
		pipes.second.destroy()
	})

	it('Should have logical equality', function () {
		const info1a = new ServiceJsonRpcDescriptor(calcDescriptorUtf8Http.moniker, Formatters.Utf8, MessageDelimiters.HttpLikeHeaders)
		const info1b = new ServiceJsonRpcDescriptor(calcDescriptorUtf8Http.moniker, Formatters.Utf8, MessageDelimiters.HttpLikeHeaders)
		const moniker = ServiceMoniker.create('SomeMoniker')
		const info2 = new ServiceJsonRpcDescriptor(moniker, Formatters.Utf8, MessageDelimiters.HttpLikeHeaders)
		const info3a = new ServiceJsonRpcDescriptor(moniker, Formatters.MessagePack, MessageDelimiters.BigEndianInt32LengthHeader)
		const info3b = new ServiceJsonRpcDescriptor(moniker, Formatters.Utf8, MessageDelimiters.BigEndianInt32LengthHeader)

		assert(info1a.equals(info1b), 'Should be equal with same moniker, formatters, and message delimiters')
		assert(!info1a.equals(info2), 'Should not be equal with different monikers')
		assert(!info2.equals(info3a), 'Should not be equal with different formatter and message delimiter')
		assert(!info2.equals(info3b), 'Should not be equal with different message delimiter')
	})

	describe('general marshalable objects', function () {
		interface IPhone extends IDisposable {
			placeCall(callerName: string): Promise<string>
		}

		interface IServer {
			callMeBack(clientPhone: IPhone): Promise<string>
			callingAllPhones(...clientPhones: IPhone[]): Promise<string[]>
			callMeLater(clientPhone: IPhone): Promise<void> | void
			providePhone(): IPhone | Promise<IPhone>
			providePhoneWithCallLifetime(): IPhone | Promise<IPhone>
			isThisYourPhone(phone: IPhone): IPhone | null | Promise<IPhone | null>
			throwInside(phone: IPhone): Promise<void>
		}

		class Server implements IServer {
			public clientReadyForCall: Promise<void> | undefined
			public deferredClientCallResult: Promise<string> | undefined
			readonly serverPhone = new Phone('server', 'explicit')

			async callMeBack(clientPhone: IPhone): Promise<string> {
				const response = await clientPhone.placeCall('server')
				return response
			}

			async callingAllPhones(...clientPhonesAndCT: (IPhone | CancellationToken)[]): Promise<string[]> {
				const clientPhones = clientPhonesAndCT.slice(0, clientPhonesAndCT.length - 1) as IPhone[]
				return Promise.all(clientPhones.map((phone, i) => phone.placeCall(`server ${i + 1}`)))
			}

			callMeLater(clientPhone: IPhone) {
				this.deferredClientCallResult = new Promise<string>(async (resolve, reject) => {
					try {
						await this.clientReadyForCall
						const result = await clientPhone.placeCall('server')
						clientPhone.dispose()
						resolve(result)
					} catch (reason) {
						reject(reason)
					}
				})
			}

			providePhone() {
				return this.serverPhone
			}

			providePhoneWithCallLifetime() {
				// This will always fail, because returning call-lifetime object is not allowed.
				return new Phone('server', 'call')
			}

			isThisYourPhone(phone: IPhone) {
				return phone === this.serverPhone ? phone : null
			}

			async throwInside() {
				throw new Error('throwing as requested.')
			}
		}

		class Phone implements IPhone, RpcMarshalable {
			readonly _jsonRpcMarshalableLifetime: MarshaledObjectLifetime
			readonly disposed: Promise<void>
			private disposalSource?: () => void

			constructor(
				public readonly owner: string,
				lifetime?: MarshaledObjectLifetime
			) {
				this._jsonRpcMarshalableLifetime = lifetime ?? 'explicit' // call lifetime isn't supported yet.
				this.disposed = new Promise<void>(resolve => (this.disposalSource = resolve))
			}

			placeCall(callerName: string): Promise<string> {
				return Promise.resolve(`Hi, ${this.owner}. This is ${callerName}.`)
			}

			dispose() {
				this.disposalSource!()
			}
		}

		let server: Server
		let rpc: IServer & IDisposable

		const serverDescriptor = new ServiceJsonRpcDescriptor(ServiceMoniker.create('test'), Formatters.Utf8, MessageDelimiters.HttpLikeHeaders)

		beforeEach(function () {
			server = new Server()

			const pipes = FullDuplexStream.CreatePair()
			serverDescriptor.constructRpc(server, pipes.first)
			rpc = serverDescriptor.constructRpc<IServer>(pipes.second)
		})

		it('as arguments', async function () {
			const response = await rpc.callMeBack(new Phone('client'))
			assert.strictEqual(response, 'Hi, client. This is server.')
		})

		it('as return value', async function () {
			const serverPhone = await rpc.providePhone()
			const response = await serverPhone.placeCall('client')
			assert.strictEqual(response, 'Hi, server. This is client.')
		})

		it('disposal of proxy releases memory', async function () {
			const serverPhone = await rpc.providePhone()
			serverPhone.dispose()
			await assert.rejects(serverPhone.placeCall('client'))
			await server.serverPhone.disposed
		})

		it('call lifetime is not yet supported', async function () {
			const phone = new Phone('client', 'call')
			await assert.rejects(rpc.callMeBack(phone))
		})

		it.skip('lifetime is scoped to the call', async function () {
			const phone = new Phone('client', 'call')
			server.clientReadyForCall = new Promise<void>(async (resolve, reject) => {
				try {
					await rpc.callMeLater(phone)
					resolve()
				} catch (reason) {
					reject(reason)
				}
			})
			await server.clientReadyForCall
			await assert.rejects(server.deferredClientCallResult!)
		})

		it('lifetime exceeds scope of the call', async function () {
			const phone = new Phone('client', 'explicit')
			server.clientReadyForCall = new Promise<void>(async (resolve, reject) => {
				try {
					await rpc.callMeLater(phone)
					resolve()
				} catch (reason) {
					reject(reason)
				}
			})
			await server.clientReadyForCall
			const response = await server.deferredClientCallResult
			assert.strictEqual(response, 'Hi, client. This is server.')
		})

		it('can pass the proxy back and forth', async function () {
			const serverPhone = await rpc.providePhone()
			const result = await rpc.isThisYourPhone(serverPhone)
			assert.strictEqual(result, serverPhone)
		})

		it('lifetime of call in return value is disallowed', async function () {
			await assert.rejects(async () => await rpc.providePhoneWithCallLifetime())
		})

		it('multiple marshaled objects', async function () {
			const phone1 = new Phone('client 1')
			const phone2 = new Phone('client 2')
			const responses = await rpc.callingAllPhones(phone1, phone2)
			assert.deepEqual(responses, ['Hi, client 1. This is server 1.', 'Hi, client 2. This is server 2.'])
		})

		it('resources released when server throws', async function () {
			const phone = new Phone('client')
			await assert.rejects(rpc.throwInside(phone))
			await phone.disposed
		})
	})

	describe('IObserver<T>', function () {})
})

describe('Various formatters and delimiters', function () {
	interface Parameters {
		formatter: Formatters
		delimiter: MessageDelimiters
		invalid?: boolean
	}

	const testParameters: Parameters[] = [
		{ formatter: Formatters.Utf8, delimiter: MessageDelimiters.HttpLikeHeaders },
		{ formatter: Formatters.MessagePack, delimiter: MessageDelimiters.HttpLikeHeaders, invalid: true },
		{ formatter: Formatters.Utf8, delimiter: MessageDelimiters.BigEndianInt32LengthHeader },
		{ formatter: Formatters.MessagePack, delimiter: MessageDelimiters.BigEndianInt32LengthHeader },
	]

	testParameters.forEach(value => {
		const invalidSuffix = value.invalid ? ' (invalid)' : ''
		it(`${value.formatter}+${value.delimiter}${invalidSuffix}`, async () => {
			if (value.invalid) {
				assert.throws(() => new ServiceJsonRpcDescriptor(calcDescriptorUtf8Http.moniker, value.formatter, value.delimiter))
				return
			}

			const descriptor = new ServiceJsonRpcDescriptor(calcDescriptorUtf8Http.moniker, value.formatter, value.delimiter)
			const pipes = FullDuplexStream.CreatePair()
			const serverRpc = descriptor.constructRpc(new Calculator(), pipes.first)
			const clientRpc = descriptor.constructRpc<ICalculatorService>(pipes.second)
			const result = await clientRpc.add(3, 5)
			assert.strictEqual(result, 8, 'Should construct RPC and make request')
			clientRpc.dispose()
			pipes.first.end()
			pipes.second.end()
			serverRpc.dispose()
		})
	})
})

describe('Remote Service Broker Service RPC Tests', function () {
	it('Should be able to compute with a local RPC target', async function () {
		const info = new ServiceJsonRpcDescriptor(ServiceMoniker.create('RemoteServiceBroker'), Formatters.Utf8, MessageDelimiters.HttpLikeHeaders)
		const localTarget = new TestRemoteServiceBroker()
		const pipes = FullDuplexStream.CreatePair()
		const rpc = info.constructRpc<IRemoteServiceBroker>(pipes.first)
		info.constructRpc(localTarget, pipes.second)
		const clientMetadata: ServiceBrokerClientMetadata = { supportedConnections: RemoteServiceConnections.None }
		await rpc.handshake(clientMetadata)
		assert(localTarget.clientMetadata, 'Handshake request should have set client metadata')
		rpc.dispose()
		localTarget.dispose()
	})
})
