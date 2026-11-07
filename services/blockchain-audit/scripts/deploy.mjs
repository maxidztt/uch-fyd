import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { ContractFactory, JsonRpcProvider, Wallet } from 'ethers';

const envPath = fileURLToPath(new URL('../../../.env', import.meta.url));
try { process.loadEnvFile(envPath); } catch { /* Local defaults are enough for Hardhat. */ }

const rpcUrl = process.env.BLOCKCHAIN_RPC_URL ?? 'http://127.0.0.1:8545';
const provider = new JsonRpcProvider(rpcUrl);
const network = await provider.getNetwork();
const hardhatLocalKey = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const privateKey = process.env.BLOCKCHAIN_PRIVATE_KEY
  ?? (network.chainId === 31337n ? hardhatLocalKey : undefined);
if (!privateKey) throw new Error('Definí BLOCKCHAIN_PRIVATE_KEY para desplegar en esta red.');

const artifactPath = new URL('../artifacts/contracts/EventAnchor.sol/EventAnchor.json', import.meta.url);
const artifact = JSON.parse(await readFile(artifactPath, 'utf8'));
const wallet = new Wallet(privateKey, provider);
const factory = new ContractFactory(artifact.abi, artifact.bytecode, wallet);
const contract = await factory.deploy();
await contract.waitForDeployment();

console.log(`BLOCKCHAIN_CONTRACT_ADDRESS=${await contract.getAddress()}`);
console.log(`BLOCKCHAIN_CHAIN_ID=${network.chainId}`);
