# 야추채인

<img src="public/avatars/dice-mascot.webp" width="120" alt="주사위 캐릭터">

일주일마다 열리는 야추 주사위 대회 탈중앙화 앱입니다. 주사위 굴림, 점수 계산, 순위, 상금 지급을 모두 이더리움 스마트 컨트랙트가 처리하고, 한 주 동안 가장 높은 점수를 낸 플레이어가 그 주의 상금을 받습니다.

![대회 메인 화면](docs/screenshots/main.png)

## 구조

| 부분 | 하는 일 |
| --- | --- |
| 스마트 컨트랙트 [`contracts/`](contracts) | 주사위 눈 저장, 점수 계산, 주간 순위와 상금 풀 관리, 상금 지급 |
| Chainlink VRF v2.5 | 굴릴 때마다 위조 여부를 검증할 수 있는 난수 제공 |
| 화면 [`src/`](src) | React와 three.js로 만든 3D 주사위, 점수표, 순위표, 주사위 캐릭터 안내 |
| MetaMask | 판 시작, 다시 굴리기, 점수 기록 거래 서명 |

한 판의 흐름은 다음과 같습니다.

1. 판을 시작하면 컨트랙트가 VRF에 난수를 요청합니다.
2. 난수가 도착하면 유지하지 않은 주사위의 눈이 정해집니다.
3. 남길 주사위를 고르고 다시 굴립니다. 턴마다 최대 3번 굴릴 수 있습니다.
4. 점수 칸을 고르면 컨트랙트가 저장된 주사위로 점수를 직접 계산합니다.
5. 12칸을 모두 채우면 최종 점수가 주간 순위에 올라갑니다.
6. 주가 끝나면 최고점 보유자가 상금을 수령합니다. 동점이면 똑같이 나눕니다.

| 주사위 유지 | 12턴 완료와 순위표 |
| --- | --- |
| ![주사위 유지](docs/screenshots/hold.png) | ![12턴 완료](docs/screenshots/finished.png) |

## 특징

- 굴림마다 VRF 난수를 받아서 플레이어도 운영자도 결과를 미리 알 수 없습니다.
- 플레이어는 칸만 고르고 점수는 컨트랙트가 계산하므로 점수 위조가 불가능합니다.
- 별도의 정산 거래가 없습니다. 점수를 기록할 때 주간 최고점이 갱신되고, 주가 끝나면 승자가 직접 수령합니다.
- 상금 풀은 예치금에서 주마다 배정되는 기본 보상과 유료 참가비로 이루어집니다. 무료 판은 주 1회, 0.001 ETH 유료 판도 지갑당 주 1회입니다.
- 운영자가 돈을 인출하거나 설정을 바꾸는 함수가 없습니다. 수수료, 기본 보상, 대회 주기, VRF 설정은 배포할 때 고정됩니다.
- VRF 응답이 없으면 기한 안에서 다시 요청하고, 기한을 넘기면 유료 참가비를 환불합니다.

| 지난 주 결과와 보상 수령 | 무료 연습 모드 |
| --- | --- |
| ![보상 수령](docs/screenshots/claim.png) | ![무료 연습](docs/screenshots/practice.png) |

## 기술 스택

- 컨트랙트: Solidity 0.8.28, Hardhat 3, Hardhat Ignition, Chainlink VRF v2.5
- 화면: React 19, Vite 7, TypeScript, ethers.js 6, three.js
- 테스트: Mocha, Solidity 테스트, 모의 VRF 코디네이터
- 네트워크: Sepolia 테스트넷, 개발용 Hardhat 로컬 체인

## 로컬에서 실행

Node.js와 npm이 필요합니다.

```bash
npm install
npm test
```

로컬 체인과 모의 VRF로 실행하려면 터미널 세 개를 씁니다.

```bash
# 1. 로컬 체인
npm run chain

# 2. 모의 VRF 코디네이터와 게임 컨트랙트 배포 (계속 켜 두면 난수 요청에 응답)
npm run deploy:local
```

2번이 출력한 `address`와 `coordinator` 값을 `.env.local`에 넣습니다.

```bash
VITE_CHAIN_ID=31337
VITE_CONTRACT_ADDRESS=<address 값>
VITE_VRF_COORDINATOR=<coordinator 값>
VITE_LOCAL_DEMO_WALLET=1
```

```bash
# 3. 화면
npm run dev
```

`?mode=practice`를 붙이면 지갑 없이 무료 연습 모드로 열립니다.

## Sepolia 배포

`deploy.html` 화면에서 배포 준비를 확인한 뒤 MetaMask로 배포합니다. 배포 전에 Chainlink VRF v2.5 구독이 있어야 하고, 다음 값을 `.env.local`에 설정합니다.

- `VITE_VRF_SUBSCRIPTION_ID`: VRF 구독 번호
- `VITE_VRF_PAYMENT`: 결제 통화 `ETH` 또는 `LINK`
- `VITE_VRF_PLAYERS`: 참가할 지갑 주소
- `VITE_VRF_DURATION_SECONDS`, `VITE_VRF_CUTOFF_SECONDS`, `VITE_VRF_RESPONSE_SECONDS`: 대회 주기, 마감 전 시작 제한, 응답 기한

배포 후 구독 관리 화면에서 새 컨트랙트를 소비자로 등록하고, `VITE_CONTRACT_ADDRESS`에 새 주소를 넣습니다.

![대회 열기 화면](docs/screenshots/deploy.png)
