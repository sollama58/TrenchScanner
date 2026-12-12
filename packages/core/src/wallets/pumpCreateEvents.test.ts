import { describe, expect, it } from "vitest";
import { launchesFromLogs, PUMP_FUN_MINT_AUTHORITY } from "./pumpCreateEvents.js";

const PUMP = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
/** A mainnet CreateV2 transaction of 2026-12-05, its whole log (the create, then the dev's buy). */
const KWEEBO = [
  "Program ComputeBudget111111111111111111111111111111 invoke [1]",
  "Program ComputeBudget111111111111111111111111111111 success",
  "Program ComputeBudget111111111111111111111111111111 invoke [1]",
  "Program ComputeBudget111111111111111111111111111111 success",
  "Program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P invoke [1]",
  "Program log: Instruction: CreateV2",
  "Program 11111111111111111111111111111111 invoke [2]",
  "Program 11111111111111111111111111111111 success",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb invoke [2]",
  "Program log: MetadataPointerInstruction::Initialize",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb consumed 1331 of 410876 compute units",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb success",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb invoke [2]",
  "Program log: Instruction: InitializeMint2",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb consumed 2094 of 407850 compute units",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb success",
  "Program 11111111111111111111111111111111 invoke [2]",
  "Program 11111111111111111111111111111111 success",
  "Program ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL invoke [2]",
  "Program log: Create",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb invoke [3]",
  "Program log: Instruction: GetAccountDataSize",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb consumed 1426 of 385911 compute units",
  "Program return: TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb qgAAAAAAAAA=",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb success",
  "Program 11111111111111111111111111111111 invoke [3]",
  "Program 11111111111111111111111111111111 success",
  "Program log: Initialize the associated token account",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb invoke [3]",
  "Program log: Instruction: InitializeImmutableOwner",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb consumed 734 of 379663 compute units",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb success",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb invoke [3]",
  "Program log: Instruction: InitializeAccount3",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb consumed 2852 of 376593 compute units",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb success",
  "Program ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL consumed 19307 of 392744 compute units",
  "Program ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL success",
  "Program 11111111111111111111111111111111 invoke [2]",
  "Program 11111111111111111111111111111111 success",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb invoke [2]",
  "Program log: TokenMetadataInstruction: Initialize",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb consumed 4845 of 345372 compute units",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb success",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb invoke [2]",
  "Program log: TokenMetadataInstruction: UpdateAuthority",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb consumed 5187 of 338228 compute units",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb success",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb invoke [2]",
  "Program log: Instruction: MintTo",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb consumed 2126 of 330817 compute units",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb success",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb invoke [2]",
  "Program log: Instruction: SetAuthority",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb consumed 1477 of 326723 compute units",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb success",
  "Program data: G3KpTd7rY3YGAAAAS3dlZWJvDQAAAENoaWxsZXN0IEZyb2dQAAAAaHR0cHM6Ly9pcGZzLmlvL2lwZnMvYmFma3JlaWVsaXFocjUyYTJ2YzducDU1NmNkejdnMmNkbWxvYW9iNXpkYWU0bHc0bGtha3Uzb2hheHE8gZ1PAxZbB8+R+oNoi2zbN8q/zSeV0gIe5UhIDoRmv6ykWKRC/88qN9BCiknR2mjzvgXIUz05BsGY/QlzVHFpSNFW3BB5aV/vqQJVgw7aCNI3AKXaDgmusrCcCAUzwKPkL3fadvXF0WefljjDqkQH57Kq9QZF8niwg2TaZ9+yeH1NFGsAAAAAABDYR+PPAwAArCP8BgAAAAB4xftR0QIAAIDGpH6NAwAG3fbh7nWP3hhCXbzkbM3athr8TYO5DSf+vfko2KGL/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAArCP8BgAAAAAAAAAAAAAAAQA=",
  "Program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P invoke [2]",
  "Program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P consumed 2197 of 318666 compute units",
  "Program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P success",
  "Program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P consumed 109013 of 423799 compute units",
  "Program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P success",
  "Program ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL invoke [1]",
  "Program log: CreateIdempotent",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb invoke [2]",
  "Program log: Instruction: GetAccountDataSize",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb consumed 1495 of 306526 compute units",
  "Program return: TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb qgAAAAAAAAA=",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb success",
  "Program 11111111111111111111111111111111 invoke [2]",
  "Program 11111111111111111111111111111111 success",
  "Program log: Initialize the associated token account",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb invoke [2]",
  "Program log: Instruction: InitializeImmutableOwner",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb consumed 734 of 300209 compute units",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb success",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb invoke [2]",
  "Program log: Instruction: InitializeAccount3",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb consumed 3107 of 297142 compute units",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb success",
  "Program ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL consumed 21034 of 314786 compute units",
  "Program ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL success",
  "Program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P invoke [1]",
  "Program log: Instruction: BuyExactSolIn",
  "Program 11111111111111111111111111111111 invoke [2]",
  "Program 11111111111111111111111111111111 success",
  "Program pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ invoke [2]",
  "Program log: Instruction: GetFeesWithQuoteMint",
  "Program pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ consumed 3363 of 254448 compute units",
  "Program return: pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ AAAAAAAAAABfAAAAAAAAAB4AAAAAAAAA",
  "Program pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ success",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb invoke [2]",
  "Program log: Instruction: TransferChecked",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb consumed 2977 of 245896 compute units",
  "Program TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb success",
  "Program 11111111111111111111111111111111 invoke [2]",
  "Program 11111111111111111111111111111111 success",
  "Program 11111111111111111111111111111111 invoke [2]",
  "Program 11111111111111111111111111111111 success",
  "Program 11111111111111111111111111111111 invoke [2]",
  "Program 11111111111111111111111111111111 success",
  "Program 11111111111111111111111111111111 invoke [2]",
  "Program 11111111111111111111111111111111 success",
  "Program 11111111111111111111111111111111 invoke [2]",
  "Program 11111111111111111111111111111111 success",
  "Program data: vdt/007mYe48gZ1PAxZbB8+R+oNoi2zbN8q/zSeV0gIe5UhIDoRmv7Bo3joAAAAA6oVanxofAAABSNFW3BB5aV/vqQJVgw7aCNI3AKXaDgmusrCcCAUzwKN9TRRrAAAAALAUAjcHAAAAFop9qMiwAwCwaN46AAAAABbyalw3sgIAhmTG7WL2X9heAXrQVCNvLvYq9FG28BXffRbhLUrkb4tfAAAAAAAAAD0rjwAAAAAA5C932nb1xdFnn5Y4w6pEB+eyqvUGRfJ4sINk2mffsngeAAAAAAAAABM2LQAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAGJ1eV9leGFjdF9zb2xfaW4AAAAAAAAAAAAAAAAAAAAAAIgTAAAAAAAAnpVHAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACwaN46AAAAALAUAjcHAAAAsGjeOgAAAAAeAAAAAAAAABM2LQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "Program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P invoke [2]",
  "Program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P consumed 2197 of 223053 compute units",
  "Program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P success",
  "Program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P consumed 75334 of 293752 compute units",
  "Program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P success",
];
/** Another one's Pump.fun frame. */
const JESUS = [
  "Program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P invoke [1]",
  "Program log: Instruction: CreateV2",
  "Program data: G3KpTd7rY3YNAAAAU29vIGRpZCBqZXN1cwkAAABTb28gamVzdXNQAAAAaHR0cHM6Ly9pcGZzLmlvL2lwZnMvYmFma3JlaWNocXI3M3I0Z3F0ZWxsdDQza25rM3FyZmhoeTVneXBlcHh3dzRwZ25odnVtN2Fwdmx5NHGb45sbgbIVbSlYZyNChpsoF6f0MaA40U9KSvU3eeZB790NnWRcJaMUQFOLsWh2Ib4im73bOrUkFfeRxOQWoK1LH+WTSjEBu+QjBtGCBfuvUSbSufZpMA+xEVwVvbryMvwf5ZNKMQG75CMG0YIF+69RJtK59mkwD7ERXBW9uvIy/FtNFGsAAAAAABDYR+PPAwAArCP8BgAAAAB4xftR0QIAAIDGpH6NAwAG3fbh7nWP3hhCXbzkbM3athr8TYO5DSf+vfko2KGL/AEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAArCP8BgAAAAAAAAAAAAAAAAA=",
  "Program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P success",
];

describe("launchesFromLogs", () => {
  it("reads Pump.fun's CreateEvent: mint, names, URI, curve, signer and creator", () => {
    expect(launchesFromLogs(KWEEBO)).toEqual([
      {
        mint: "55C6RnbP2HjM6VVC5TDqnkyDJg7efsoD9zi16RzWpump",
        name: "Kweebo",
        symbol: "Chillest Frog",
        uri: "https://ipfs.io/ipfs/bafkreieliqhr52a2vc7np556cdz7g2cdmloaob5zdae4lw4lkaku3ohaxq",
        bondingCurve: "CcvUR61KDwmHWnWe7cJutNjmoqZJE7NmXU6GcbuqkgHN",
        user: "5uFVi69o8Er6eeu9YqZyZc3Zt1MmiTLJYrsqpeRwo5tv",
        creator: "GMjwJL9zD2aNTShDor9993XL5jxVevvuHBvAs36Zutj9",
        atMs: 1796492669000,
        isMayhemMode: false,
      },
    ]);
    const [jesus] = launchesFromLogs(JESUS);
    expect(jesus).toMatchObject({
      mint: "BVXVMquVbi7CtKVP3nE6TMYHwtTmRo4sQni6omFPpump",
      name: "Soo did jesus",
      symbol: "Soo jesus",
      user: "39WgDrVwJ8irBQuvhJ296ZSUs6Wsw1H9rtxb88ZbuC59",
      creator: "39WgDrVwJ8irBQuvhJ296ZSUs6Wsw1H9rtxb88ZbuC59",
      // Checked on chain 2026-12-12: its ["mayhem-state", mint] PDA exists, Kweebo's does not.
      isMayhemMode: true,
    });
  });

  it("leaves the Mayhem flag out when the event stops short of it or carries a byte it doesn't know", () => {
    const line = JESUS.find((l) => l.startsWith("Program data: "))!;
    const bytes = Buffer.from(line.slice("Program data: ".length), "base64");
    // The Mayhem byte's offset: past the strings, four keys, the clock, four u64s and a key.
    let at = 8;
    for (let i = 0; i < 3; i++) at += 4 + bytes.readUInt32LE(at);
    at += 4 * 32 + 8 + 4 * 8 + 32;
    expect(bytes[at]).toBe(1);
    const asLogs = (b: Buffer) => [`Program ${PUMP} invoke [1]`, `Program data: ${b.toString("base64")}`];
    expect(launchesFromLogs(asLogs(bytes.subarray(0, at)))[0]).not.toHaveProperty("isMayhemMode");
    const odd = Buffer.from(bytes);
    odd[at] = 7;
    expect(launchesFromLogs(asLogs(odd))[0]).not.toHaveProperty("isMayhemMode");
  });

  it("skips the dev's buy, other programs' frames, and lines that don't decode", () => {
    const data = KWEEBO.find((l) => l.startsWith("Program data: G3Kp"))!;
    // The same bytes logged from another program's frame are not Pump.fun's event.
    expect(launchesFromLogs(["Program 11111111111111111111111111111111 invoke [1]", data])).toEqual([]);
    expect(launchesFromLogs([`Program ${PUMP} invoke [1]`, "Program data: not-base64!!", "garbage"])).toEqual(
      [],
    );
    // Cut short: no launch rather than a wrong one.
    expect(launchesFromLogs([`Program ${PUMP} invoke [1]`, data.slice(0, 200)])).toEqual([]);
    expect(launchesFromLogs(null as unknown as string[])).toEqual([]);
  });

  it("names the mint authority every create signs", () => {
    expect(PUMP_FUN_MINT_AUTHORITY).toBe("TSLvdd1pWpHVjahSpsvCXUbgwsL3JAcvokwaKt1eokM");
  });
});
