// checksum_address.js
import { ethers } from "ethers";   // <-- use import instead of require
const address = '0x53aecedc1c411982eede262ff0e59b4f7cf4ceaf';
console.log(ethers.getAddress(address));
