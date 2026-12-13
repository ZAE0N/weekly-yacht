import { Interface, getBytes, isAddress, keccak256, type Provider } from "ethers";

// Runtime fingerprints from Solidity 0.8.28, with constructor immutables masked.
const classicRuntimes = [
  { length: 5986, offsets: [641, 700, 1077, 1140, 1176, 3043, 3101, 3150], hash: "0x7ff32bc98505636147bdbe99521ff7a1eeb4f12e4e7b6e8bd9bfbf31cc6f3a65" },
  { length: 5999, offsets: [641, 700, 1077, 1140, 1176, 2506, 2564, 3914], hash: "0x770fee61b05bebc0fcda7b91a49a3b8eb25af8684b640a67b79ccee5e083a363" },
  { length: 6170, offsets: [683, 742, 1119, 1182, 1218, 2287, 2345, 3893], hash: "0x16124b1fb7b875922a6da17954e8f0cc7854f5ef4d87aa188f3fe3e767642914" },
];
const vrfRuntime = {
  length: 11996, offsets: [1048, 1355, 2093, 2276, 2312, 5408, 5466, 8903],
  hash: "0x37fca17e9372226d3a254c3722ebfa502279e35f865ac4d6aee6569c8a07e749",
};
export const vrfCreationHash = "0xa3f08c9bf44332b231c5b230253c1402762da9593e6a4d1443ec3340829bce7c";
export const sepoliaCoordinator = "0x9DdfaCa8183c41ad55329BdeeD9F6A8d53168B1B";
const vrfAbi = new Interface(["function vrfCoordinator() view returns (address)"]);

export function isWeeklyYacht(code: string, vrf = false): boolean {
  const runtime = getBytes(code);
  const fingerprint = (vrf ? [vrfRuntime] : classicRuntimes).find(({ length }) => runtime.length === length);
  if (!fingerprint) return false;
  for (const start of fingerprint.offsets) runtime.fill(0, start, start + 32);
  return keccak256(runtime) === fingerprint.hash;
}

export async function verifyWeeklyYacht(provider: Pick<Provider, "getCode" | "call">, address: string, coordinator?: string) {
  if (!isWeeklyYacht(await provider.getCode(address), coordinator !== undefined)) {
    throw new Error("야추채인 컨트랙트 주소를 확인할 수 없습니다.");
  }
  if (coordinator !== undefined) {
    if (!isAddress(coordinator)) throw new Error("난수 서비스의 계약 주소를 확인해 주세요.");
    const data = vrfAbi.encodeFunctionData("vrfCoordinator");
    const response = await provider.call({ to: address, data });
    const [configured] = vrfAbi.decodeFunctionResult("vrfCoordinator", response);
    if (configured.toLowerCase() !== coordinator.toLowerCase()) {
      throw new Error("대회 계약이 연결된 난수 서비스 주소와 설정값이 다릅니다.");
    }
  }
}
