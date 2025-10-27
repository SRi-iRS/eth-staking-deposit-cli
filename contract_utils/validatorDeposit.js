const Web3 = require('web3');
const axios = require('axios');
const fs = require('fs');

// Path where contract info is stored
const CONTRACT_INFO_PATH = './contract-info.json';

// Load deposit data from JSON file
const depositDataList = require('/home/shree/vlinder_workspace/QuraniumCrust/my-eth-staking-cli/validator_keys/deposit_data-1753369689.json');

async function main() {
  // Connect to the nodes
  const localNodeUrl = 'http://127.0.0.1:8545'; // Local geth with keys
  const remoteNodeUrl = 'http://135.234.113.13:8545'; // Remote node for broadcasting

  const localWeb3 = new Web3(localNodeUrl);
  const remoteWeb3 = new Web3(remoteNodeUrl);

  const address = '0xE7B05333E17E377B01218259D78AB3BCB6A2A8F7'.toLowerCase();

  try {
    // Load the existing contract information
    console.log('Loading contract information from file...');
    const contractInfo = loadContractInfo();

    if (!contractInfo) {
      throw new Error('Failed to load contract information. Make sure contract-info.json exists.');
    }

    console.log(`Contract found at address: ${contractInfo.address}`);

    // Create contract instance
    const contract = new remoteWeb3.eth.Contract(contractInfo.abi, contractInfo.address);

    console.log(`Found ${depositDataList.length} deposits to process`);
    console.log("Using account:", address);

    // Process each deposit data entry sequentially
    for (let i = 0; i < depositDataList.length; i++) {
      const depositData = depositDataList[i];
      console.log(`\n--- Processing deposit ${i + 1}/${depositDataList.length} ---`);
      console.log(`Pubkey: ${depositData.pubkey.substring(0, 20)}...`);

      try {
        // Call deposit method for this specific deposit data
        await executeContractMethod(
          localNodeUrl,
          remoteWeb3,
          address,
          contractInfo.address,
          contract.methods.deposit(
            `0x${depositData.pubkey}`,
            `0x${depositData.withdrawal_credentials}`,
            `0x${depositData.signature}`,
            `0x${depositData.deposit_data_root}`
          ).encodeABI(),
          remoteWeb3.utils.toWei("32", "ether") // 32 ETH value for deposit
        );

        console.log(`✅ Deposit ${i + 1} successful for pubkey ${depositData.pubkey}`);

        // Optional: Add a small delay between deposits to avoid overwhelming the network
        if (i < depositDataList.length - 1) {
          console.log('Waiting 2 seconds before next deposit...');
          await new Promise(resolve => setTimeout(resolve, 2000));
        }

      } catch (error) {
        console.error(`❌ Deposit ${i + 1} failed for pubkey ${depositData.pubkey}:`, error);

        // You can choose to continue with other deposits or stop on first error
        // To stop on first error, uncomment the next line:
        // throw error;
      }
    }

    console.log('\n🎉 All deposits processed!');

  } catch (error) {
    console.error('Error in main execution:', error);
  }
}


// Function to send direct JSON-RPC call to sign a transaction
async function directRpcSignTransaction(nodeUrl, txDetails) {
  try {
    const response = await axios.post(nodeUrl, {
      jsonrpc: '2.0',
      method: 'eth_signTransaction',
      params: [txDetails],
      id: 1
    }, {
      headers: {
        'Content-Type': 'application/json'
      }
    });

    if (response.data.error) {
      throw new Error(`RPC Error: ${JSON.stringify(response.data.error)}`);
    }

    // Handle different response formats
    const result = response.data.result;
    if (typeof result === 'string') {
      return result; // It's already a raw transaction string
    } else if (result && result.raw) {
      return result.raw; // Extract the raw property
    } else {
      throw new Error(`Unexpected response format: ${JSON.stringify(result)}`);
    }
  } catch (error) {
    console.error('Error signing transaction via direct RPC:', error);
    throw error;
  }
}

// Execute contract method using direct RPC signature
async function executeContractMethod(localNodeUrl, remoteWeb3, from, contractAddress, encodedABI, value = '0x0') {
  // Get transaction details from remote chain
  const nonce = await remoteWeb3.eth.getTransactionCount(from);
  const gasPrice = await remoteWeb3.eth.getGasPrice();
  const chainId = await remoteWeb3.eth.getChainId();

  // Convert value to hex if it's not already
  const hexValue = typeof value === 'string' && value.startsWith('0x') ? value : remoteWeb3.utils.toHex(value);

  // Estimate gas for method execution
  const gasEstimate = await remoteWeb3.eth.estimateGas({
    from: from,
    to: contractAddress,
    data: encodedABI,
    value: hexValue
  });
  console.log(`Estimated gas for method execution: ${gasEstimate}`);

  // Transaction details for method execution
  const txDetails = {
    from: from,
    to: contractAddress,
    nonce: remoteWeb3.utils.toHex(nonce),
    gasPrice: remoteWeb3.utils.toHex(gasPrice),
    gas: remoteWeb3.utils.toHex(Math.floor(gasEstimate * 1.2)), // Add 20% buffer
    value: hexValue, // Ensure value is in hex format
    data: encodedABI,
    chainId: remoteWeb3.utils.toHex(chainId)
  };

  console.log('Contract method execution transaction details:', txDetails);

  // Sign on local node via direct RPC
  const signedRawTx = await directRpcSignTransaction(localNodeUrl, txDetails);
  console.log('Transaction signed. Broadcasting to remote node...');

  // Send to remote node
  try {
    const receipt = await remoteWeb3.eth.sendSignedTransaction(signedRawTx);
    console.log('Contract method execution transaction hash:', receipt.transactionHash);
    return receipt;
  } catch (error) {
    console.error('Error sending transaction:', error);

    // Try using direct JSON-RPC for sending as well
    console.log('Attempting to send via direct RPC...');
    const sendResponse = await axios.post(remoteNodeUrl, {
      jsonrpc: '2.0',
      method: 'eth_sendRawTransaction',
      params: [signedRawTx],
      id: 1
    }, {
      headers: {
        'Content-Type': 'application/json'
      }
    });

    if (sendResponse.data.error) {
      throw new Error(`Send Error: ${JSON.stringify(sendResponse.data.error)}`);
    }

    const txHash = sendResponse.data.result;
    console.log('Transaction sent! Hash:', txHash);

    // Wait for the transaction to be mined
    return await waitForTransaction(remoteWeb3, txHash);
  }
}

// Wait for a transaction to be mined
async function waitForTransaction(web3, txHash, maxAttempts = 30) {
  console.log(`Waiting for transaction ${txHash} to be mined...`);

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const receipt = await web3.eth.getTransactionReceipt(txHash);
      if (receipt) {
        console.log('Transaction mined!');
        return receipt;
      }
    } catch (error) {
      console.log(`Attempt ${attempt + 1}: Transaction not yet mined...`);
    }

    // Wait for 2 seconds before checking again
    await new Promise(resolve => setTimeout(resolve, 2000));
  }

  throw new Error(`Transaction not mined after ${maxAttempts} attempts`);
}

// Load contract info from file
function loadContractInfo() {
  try {
    const data = fs.readFileSync(CONTRACT_INFO_PATH);
    return JSON.parse(data);
  } catch (error) {
    console.error('Error loading contract info:', error);
    return null;
  }
}

main()
  .then(() => process.exit(0))
  .catch(error => {
    console.error(error);
    process.exit(1);
  });