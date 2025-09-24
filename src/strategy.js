const { ethers } = require("ethers");
const uuid = require("uuid");
const EventEmitter = require("events");

const {
  HTTPS_URL,
  WSS_URL,
  PRIVATE_KEY,
  SIGNING_KEY,
  BOT_ADDRESS,
} = require("./constants");
const { logger, blacklistTokens, ZERO_ADDRESS } = require("./constants");
const { loadAllPoolsFromV2 } = require("./pools");
const { generateTriangularPaths } = require("./paths");
const { batchGetUniswapV2Reserves } = require("./multi");
const { streamNewBlocks } = require("./streams");
const {
  getTouchedPoolReserves,
  calculateNextBlockBaseFee,
} = require("./utils");
const { Bundler, Flashloan } = require("./bundler");

async function main() {
  const provider = new ethers.providers.JsonRpcProvider(HTTPS_URL);

  const factoryAddresses = ["0x7E0987E5b3a30e3f2828572Bb659A548460a3003"];
  const factoryBlocks = [6000000];

  // const factoryAddresses = ["0x5757371414417b8c6caad45baef941abc7d3ab32"]; // QuickSwap on Polygon
  // const factoryBlocks = [13140000];

  let pools = await loadAllPoolsFromV2(
    HTTPS_URL,
    factoryAddresses,
    factoryBlocks,
    50000
  );
  logger.info(`Initial pool count: ${Object.keys(pools).length}`);

  const usdcAddress = "0x1c7d4b196cb0c7b01d743fbc6116a902379c7238";
  const usdcDecimals = 6;

  let paths = generateTriangularPaths(pools, usdcAddress);

  // Filter pools that were used in arb paths
  pools = {};
  for (let path of paths) {
    if (!path.shouldBlacklist(blacklistTokens)) {
      pools[path.pool1.address] = path.pool1;
      pools[path.pool2.address] = path.pool2;
      pools[path.pool3.address] = path.pool3;
    }
  }
  logger.info(`New pool count: ${Object.keys(pools).length}`);

  let s = new Date();
  let reserves = await batchGetUniswapV2Reserves(HTTPS_URL, Object.keys(pools));
  let e = new Date();
  logger.info(`Batch reserves call took: ${(e - s) / 1000} seconds`);

  // Transaction handler (can send transactions to mempool / bundles to Flashbots)
  let bundler = new Bundler(PRIVATE_KEY, SIGNING_KEY, HTTPS_URL, BOT_ADDRESS);
  await bundler.setup();

  let eventEmitter = new EventEmitter();

  streamNewBlocks(WSS_URL, eventEmitter);

  eventEmitter.on("event", async (event) => {
    if (event.type == "block") {
      let blockNumber = event.blockNumber;
      logger.info(`▪️ New Block #${blockNumber}`);

      let touchedReserves = await getTouchedPoolReserves(provider, blockNumber);
      let touchedPools = [];
      for (let address in touchedReserves) {
        let reserve = touchedReserves[address];
        if (address in reserves) {
          reserves[address] = reserve;
          touchedPools.push(address);
        }
      }

      let spreads = {};
      for (let idx = 0; idx < Object.keys(paths).length; idx++) {
        let path = paths[idx];
        let touchedPath = touchedPools.reduce((touched, pool) => {
          return touched + (path.hasPool(pool) ? 1 : 0);
        }, 0);
        if (touchedPath > 0) {
          let priceQuote = path.simulateV2Path(1, reserves);
          let spread = (priceQuote / 10 ** usdcDecimals - 1) * 100;
          if (spread > 0) {
            spreads[idx] = spread;
          }
        }
      }

      console.log("▶️ Spread over 0%: ", spreads);

      // for (let idx in spreads) {
      //   if (spreads[idx] > 0.5) {
      //     // Example threshold for profitability
      //     let path = paths[idx];
      //     let routers = [
      //       path.pool1.address,
      //       path.pool2.address,
      //       path.pool3.address,
      //     ];
      //     let pathParams = path.toPathParams(routers);

      //     // console.log(pathParams);

      //     let amountIn = 1 * 10 ** usdcDecimals; // Example amount
      //     let flashloan = Flashloan.NotUsed;
      //     let loanFrom = ZERO_ADDRESS;
      //     let maxPriorityFeePerGas = 1 * 10 ** 9; // 1 gwei
      //     let maxFeePerGas = 50 * 10 ** 9; // 50 gwei

      //     let orderTx = await bundler.orderTx(
      //       pathParams,
      //       amountIn,
      //       flashloan,
      //       loanFrom,
      //       maxPriorityFeePerGas,
      //       maxFeePerGas
      //     );
      //     console.log("order Tx successfully");
      //     let bundle = await bundler.toBundle(orderTx);
      //     console.log("To Bundle successfully");
      //     let signedBundle = await bundler.flashbots.signBundle(bundle);
      //     console.log("Sign Bundle successfully");

      //     let block = await provider.getBlock("latest");
      //     let blockNumber = block.number;
      //     let nextBaseFee = calculateNextBlockBaseFee(block);
      //     maxPriorityFeePerGas = BigInt(1);
      //     maxFeePerGas = nextBaseFee + maxPriorityFeePerGas;

      //     const targetBlock = blockNumber + 1;
      //     const replacementUuid = uuid.v4();
      //     const bundleSubmission = await bundler.flashbots.sendRawBundle(
      //       signedBundle,
      //       targetBlock,
      //       { replacementUuid }
      //     );

      //     if ("error" in bundleSubmission) {
      //       console.warn("Bundle send error");
      //     } else {
      //       console.log(
      //         `Bundle sent successfully: ${bundleSubmission.bundleHash}`
      //       );
      //     }
      //   }
      // }
    }
  });
}

module.exports = {
  main,
};
