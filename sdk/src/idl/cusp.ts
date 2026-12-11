/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/cusp.json`.
 */
export type Cusp = {
  "address": "7JkpSxtF48dJx37B5A8oMPYg6cpxRhSXnPntvo7KRLhM",
  "metadata": {
    "name": "cusp",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "CUSP: the forward market for inference on Solana. Bonded providers presell inference blocks as SPL claim tokens."
  },
  "instructions": [
    {
      "name": "acceptAdmin",
      "discriminator": [
        112,
        42,
        45,
        90,
        116,
        181,
        13,
        170
      ],
      "accounts": [
        {
          "name": "pendingAdmin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "attestProvider",
      "discriminator": [
        88,
        80,
        38,
        169,
        130,
        192,
        67,
        120
      ],
      "accounts": [
        {
          "name": "attestor",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "provider",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "input",
          "type": {
            "defined": {
              "name": "attestationInput"
            }
          }
        }
      ]
    },
    {
      "name": "buyResale",
      "discriminator": [
        71,
        230,
        159,
        123,
        90,
        231,
        111,
        104
      ],
      "accounts": [
        {
          "name": "buyer",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "usdcMint",
          "relations": [
            "config"
          ]
        },
        {
          "name": "block",
          "writable": true,
          "relations": [
            "listing"
          ]
        },
        {
          "name": "model",
          "writable": true
        },
        {
          "name": "listing",
          "writable": true
        },
        {
          "name": "listingVault",
          "writable": true
        },
        {
          "name": "claimMint",
          "relations": [
            "block"
          ]
        },
        {
          "name": "buyerClaims",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "account",
                "path": "buyer"
              },
              {
                "kind": "account",
                "path": "tokenProgram"
              },
              {
                "kind": "account",
                "path": "claimMint"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                140,
                151,
                37,
                143,
                78,
                36,
                137,
                241,
                187,
                61,
                16,
                41,
                20,
                142,
                13,
                131,
                11,
                90,
                19,
                153,
                218,
                255,
                16,
                132,
                4,
                142,
                123,
                216,
                219,
                233,
                248,
                89
              ]
            }
          }
        },
        {
          "name": "buyerUsdc",
          "writable": true
        },
        {
          "name": "sellerUsdc",
          "writable": true
        },
        {
          "name": "treasury",
          "writable": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "associatedTokenProgram",
          "address": "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "qty",
          "type": "u64"
        },
        {
          "name": "maxPrice",
          "type": "u64"
        }
      ]
    },
    {
      "name": "cancelBlock",
      "discriminator": [
        57,
        10,
        167,
        140,
        212,
        195,
        39,
        25
      ],
      "accounts": [
        {
          "name": "signer",
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "provider",
          "writable": true
        },
        {
          "name": "block",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "cancelResale",
      "discriminator": [
        215,
        11,
        117,
        119,
        200,
        163,
        110,
        66
      ],
      "accounts": [
        {
          "name": "closer",
          "docs": [
            "The seller, or anyone once the block is settled (cleanup; rent goes to the seller)."
          ],
          "signer": true
        },
        {
          "name": "seller",
          "writable": true
        },
        {
          "name": "block",
          "writable": true,
          "relations": [
            "listing"
          ]
        },
        {
          "name": "listing",
          "writable": true
        },
        {
          "name": "listingVault",
          "writable": true
        },
        {
          "name": "claimMint",
          "writable": true,
          "relations": [
            "block"
          ]
        },
        {
          "name": "sellerClaims",
          "docs": [
            "Needed only when claims go back to the seller (before the block settles)."
          ],
          "writable": true,
          "optional": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": []
    },
    {
      "name": "claimDevFees",
      "discriminator": [
        146,
        98,
        56,
        128,
        107,
        210,
        44,
        41
      ],
      "accounts": [
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "usdcMint",
          "relations": [
            "config"
          ]
        },
        {
          "name": "model",
          "writable": true
        },
        {
          "name": "treasury",
          "writable": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "developerUsdc",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": []
    },
    {
      "name": "claimRefund",
      "discriminator": [
        15,
        16,
        30,
        161,
        255,
        228,
        97,
        60
      ],
      "accounts": [
        {
          "name": "cranker",
          "docs": [
            "Anyone: the refund always goes to the channel owner's USDC account."
          ],
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "usdcMint",
          "relations": [
            "config"
          ]
        },
        {
          "name": "block",
          "writable": true,
          "relations": [
            "channel"
          ]
        },
        {
          "name": "channel",
          "writable": true
        },
        {
          "name": "escrow",
          "writable": true,
          "relations": [
            "block"
          ]
        },
        {
          "name": "ownerUsdc",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": []
    },
    {
      "name": "clearAuction",
      "discriminator": [
        134,
        224,
        172,
        82,
        51,
        143,
        234,
        32
      ],
      "accounts": [
        {
          "name": "cranker",
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "usdcMint",
          "relations": [
            "config"
          ]
        },
        {
          "name": "provider",
          "writable": true
        },
        {
          "name": "bondVault",
          "writable": true,
          "relations": [
            "provider"
          ]
        },
        {
          "name": "model",
          "writable": true
        },
        {
          "name": "block",
          "writable": true
        },
        {
          "name": "book",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  111,
                  107
                ]
              },
              {
                "kind": "account",
                "path": "block"
              }
            ]
          }
        },
        {
          "name": "escrow",
          "writable": true,
          "relations": [
            "block"
          ]
        },
        {
          "name": "treasury",
          "writable": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": []
    },
    {
      "name": "closeBlock",
      "discriminator": [
        232,
        3,
        145,
        103,
        108,
        171,
        236,
        149
      ],
      "accounts": [
        {
          "name": "cranker",
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "usdcMint",
          "relations": [
            "config"
          ]
        },
        {
          "name": "providerAuthority",
          "writable": true
        },
        {
          "name": "block",
          "writable": true
        },
        {
          "name": "book",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  111,
                  107
                ]
              },
              {
                "kind": "account",
                "path": "block"
              }
            ]
          }
        },
        {
          "name": "escrow",
          "writable": true,
          "relations": [
            "block"
          ]
        },
        {
          "name": "treasury",
          "writable": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": []
    },
    {
      "name": "closeChannel",
      "discriminator": [
        0,
        104,
        36,
        1,
        66,
        0,
        103,
        157
      ],
      "accounts": [
        {
          "name": "closer",
          "docs": [
            "The owner, or anyone once the block is settled (cleanup; rent and anything returned go to the owner)."
          ],
          "signer": true
        },
        {
          "name": "owner",
          "writable": true
        },
        {
          "name": "block",
          "writable": true,
          "relations": [
            "channel"
          ]
        },
        {
          "name": "channel",
          "writable": true
        },
        {
          "name": "channelVault",
          "writable": true
        },
        {
          "name": "claimMint",
          "writable": true,
          "relations": [
            "block"
          ]
        },
        {
          "name": "ownerClaims",
          "docs": [
            "Needed only when unserved claims go back to the owner (closing before the block settles)."
          ],
          "writable": true,
          "optional": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": []
    },
    {
      "name": "commitBid",
      "discriminator": [
        149,
        237,
        198,
        113,
        53,
        66,
        70,
        76
      ],
      "accounts": [
        {
          "name": "bidder",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "usdcMint",
          "relations": [
            "config"
          ]
        },
        {
          "name": "block",
          "writable": true
        },
        {
          "name": "bid",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  105,
                  100
                ]
              },
              {
                "kind": "account",
                "path": "block"
              },
              {
                "kind": "account",
                "path": "bidder"
              }
            ]
          }
        },
        {
          "name": "escrow",
          "writable": true,
          "relations": [
            "block"
          ]
        },
        {
          "name": "bidderUsdc",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "commitment",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "deposit",
          "type": "u64"
        }
      ]
    },
    {
      "name": "fundChannel",
      "discriminator": [
        50,
        67,
        3,
        71,
        190,
        169,
        20,
        207
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "channel"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "block"
        },
        {
          "name": "channel",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  104,
                  97,
                  110,
                  110,
                  101,
                  108
                ]
              },
              {
                "kind": "account",
                "path": "block"
              },
              {
                "kind": "account",
                "path": "owner"
              }
            ]
          }
        },
        {
          "name": "channelVault",
          "writable": true
        },
        {
          "name": "claimMint",
          "relations": [
            "block"
          ]
        },
        {
          "name": "ownerClaims",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        }
      ]
    },
    {
      "name": "initConfig",
      "docs": [
        "Signed by the program's upgrade authority; sets the admin (e.g. a Squads multisig vault) and every role."
      ],
      "discriminator": [
        23,
        235,
        115,
        232,
        168,
        96,
        1,
        231
      ],
      "accounts": [
        {
          "name": "authority",
          "docs": [
            "The program's upgrade authority, so nobody can initialize a freshly deployed program before its owner."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "program",
          "address": "7JkpSxtF48dJx37B5A8oMPYg6cpxRhSXnPntvo7KRLhM"
        },
        {
          "name": "programData"
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "usdcMint"
        },
        {
          "name": "treasury",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  116,
                  114,
                  101,
                  97,
                  115,
                  117,
                  114,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "admin",
          "type": "pubkey"
        },
        {
          "name": "params",
          "type": {
            "defined": {
              "name": "configParams"
            }
          }
        }
      ]
    },
    {
      "name": "listBlock",
      "discriminator": [
        118,
        140,
        88,
        131,
        213,
        131,
        221,
        138
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true,
          "relations": [
            "provider"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "usdcMint",
          "relations": [
            "config"
          ]
        },
        {
          "name": "provider",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  114,
                  111,
                  118,
                  105,
                  100,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "authority"
              }
            ]
          }
        },
        {
          "name": "model",
          "writable": true
        },
        {
          "name": "block",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  108,
                  111,
                  99,
                  107
                ]
              },
              {
                "kind": "account",
                "path": "provider"
              },
              {
                "kind": "arg",
                "path": "blockId"
              }
            ]
          }
        },
        {
          "name": "claimMint",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  108,
                  97,
                  105,
                  109
                ]
              },
              {
                "kind": "account",
                "path": "block"
              }
            ]
          }
        },
        {
          "name": "escrow",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  115,
                  99,
                  114,
                  111,
                  119
                ]
              },
              {
                "kind": "account",
                "path": "block"
              }
            ]
          }
        },
        {
          "name": "book",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  111,
                  107
                ]
              },
              {
                "kind": "account",
                "path": "block"
              }
            ]
          }
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "blockId",
          "type": "u64"
        },
        {
          "name": "params",
          "type": {
            "defined": {
              "name": "listBlockParams"
            }
          }
        }
      ]
    },
    {
      "name": "listResale",
      "discriminator": [
        241,
        79,
        32,
        48,
        11,
        99,
        177,
        194
      ],
      "accounts": [
        {
          "name": "seller",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "block",
          "writable": true
        },
        {
          "name": "listing",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  108,
                  105,
                  115,
                  116,
                  105,
                  110,
                  103
                ]
              },
              {
                "kind": "account",
                "path": "block"
              },
              {
                "kind": "account",
                "path": "seller"
              },
              {
                "kind": "arg",
                "path": "listingId"
              }
            ]
          }
        },
        {
          "name": "listingVault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  108,
                  105,
                  115,
                  116,
                  105,
                  110,
                  103,
                  95,
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "listing"
              }
            ]
          }
        },
        {
          "name": "claimMint",
          "relations": [
            "block"
          ]
        },
        {
          "name": "sellerClaims",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "listingId",
          "type": "u64"
        },
        {
          "name": "qty",
          "type": "u64"
        },
        {
          "name": "price",
          "type": "u64"
        }
      ]
    },
    {
      "name": "openChannel",
      "discriminator": [
        91,
        45,
        253,
        71,
        140,
        166,
        107,
        109
      ],
      "accounts": [
        {
          "name": "owner",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "block",
          "writable": true
        },
        {
          "name": "channel",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  104,
                  97,
                  110,
                  110,
                  101,
                  108
                ]
              },
              {
                "kind": "account",
                "path": "block"
              },
              {
                "kind": "account",
                "path": "owner"
              }
            ]
          }
        },
        {
          "name": "channelVault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  104,
                  97,
                  110,
                  110,
                  101,
                  108,
                  95,
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "channel"
              }
            ]
          }
        },
        {
          "name": "claimMint",
          "relations": [
            "block"
          ]
        },
        {
          "name": "ownerClaims",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        },
        {
          "name": "signer",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "proposeAdmin",
      "discriminator": [
        121,
        214,
        199,
        212,
        87,
        39,
        117,
        234
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "newAdmin",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "registerModel",
      "discriminator": [
        111,
        236,
        93,
        31,
        195,
        210,
        142,
        125
      ],
      "accounts": [
        {
          "name": "registrar",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "model",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  111,
                  100,
                  101,
                  108
                ]
              },
              {
                "kind": "arg",
                "path": "modelHash"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "modelHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "modelId",
          "type": "string"
        },
        {
          "name": "weightsHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "developer",
          "type": "pubkey"
        },
        {
          "name": "devShareBps",
          "type": "u16"
        }
      ]
    },
    {
      "name": "registerProvider",
      "discriminator": [
        254,
        209,
        54,
        184,
        46,
        197,
        109,
        78
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "usdcMint",
          "relations": [
            "config"
          ]
        },
        {
          "name": "provider",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  114,
                  111,
                  118,
                  105,
                  100,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "authority"
              }
            ]
          }
        },
        {
          "name": "bondVault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  110,
                  100
                ]
              },
              {
                "kind": "account",
                "path": "provider"
              }
            ]
          }
        },
        {
          "name": "authorityUsdc",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "name",
          "type": "string"
        },
        {
          "name": "endpoint",
          "type": "string"
        },
        {
          "name": "receiptSigner",
          "type": "pubkey"
        },
        {
          "name": "bond",
          "type": "u64"
        }
      ]
    },
    {
      "name": "reportMiss",
      "discriminator": [
        235,
        45,
        165,
        111,
        242,
        39,
        45,
        179
      ],
      "accounts": [
        {
          "name": "attestor",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "provider",
          "writable": true
        },
        {
          "name": "block",
          "writable": true,
          "relations": [
            "channel"
          ]
        },
        {
          "name": "channel",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "tokens",
          "type": "u64"
        },
        {
          "name": "evidence",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        }
      ]
    },
    {
      "name": "requestCloseChannel",
      "discriminator": [
        105,
        86,
        220,
        222,
        74,
        31,
        195,
        23
      ],
      "accounts": [
        {
          "name": "owner",
          "signer": true,
          "relations": [
            "channel"
          ]
        },
        {
          "name": "channel",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "revealBid",
      "discriminator": [
        48,
        73,
        28,
        255,
        202,
        126,
        236,
        196
      ],
      "accounts": [
        {
          "name": "bidder",
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "block",
          "writable": true
        },
        {
          "name": "bid",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  105,
                  100
                ]
              },
              {
                "kind": "account",
                "path": "block"
              },
              {
                "kind": "account",
                "path": "bidder"
              }
            ]
          }
        },
        {
          "name": "book",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  111,
                  107
                ]
              },
              {
                "kind": "account",
                "path": "block"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "price",
          "type": "u64"
        },
        {
          "name": "qty",
          "type": "u64"
        },
        {
          "name": "salt",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        }
      ]
    },
    {
      "name": "setPaused",
      "discriminator": [
        91,
        60,
        125,
        192,
        176,
        225,
        166,
        218
      ],
      "accounts": [
        {
          "name": "signer",
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "paused",
          "type": "bool"
        }
      ]
    },
    {
      "name": "settleBid",
      "discriminator": [
        39,
        141,
        108,
        215,
        181,
        98,
        229,
        171
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "usdcMint",
          "relations": [
            "config"
          ]
        },
        {
          "name": "block",
          "writable": true
        },
        {
          "name": "book",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  111,
                  107
                ]
              },
              {
                "kind": "account",
                "path": "block"
              }
            ]
          }
        },
        {
          "name": "bid",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  105,
                  100
                ]
              },
              {
                "kind": "account",
                "path": "block"
              },
              {
                "kind": "account",
                "path": "bidder"
              }
            ]
          }
        },
        {
          "name": "bidder",
          "writable": true,
          "relations": [
            "bid"
          ]
        },
        {
          "name": "escrow",
          "writable": true,
          "relations": [
            "block"
          ]
        },
        {
          "name": "claimMint",
          "writable": true,
          "relations": [
            "block"
          ]
        },
        {
          "name": "bidderUsdc",
          "writable": true
        },
        {
          "name": "bidderClaims",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "account",
                "path": "bidder"
              },
              {
                "kind": "account",
                "path": "tokenProgram"
              },
              {
                "kind": "account",
                "path": "claimMint"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                140,
                151,
                37,
                143,
                78,
                36,
                137,
                241,
                187,
                61,
                16,
                41,
                20,
                142,
                13,
                131,
                11,
                90,
                19,
                153,
                218,
                255,
                16,
                132,
                4,
                142,
                123,
                216,
                219,
                233,
                248,
                89
              ]
            }
          }
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "associatedTokenProgram",
          "address": "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "settleBlock",
      "discriminator": [
        196,
        16,
        198,
        237,
        245,
        44,
        209,
        239
      ],
      "accounts": [
        {
          "name": "cranker",
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "usdcMint",
          "relations": [
            "config"
          ]
        },
        {
          "name": "provider",
          "writable": true
        },
        {
          "name": "bondVault",
          "writable": true,
          "relations": [
            "provider"
          ]
        },
        {
          "name": "block",
          "writable": true
        },
        {
          "name": "escrow",
          "writable": true,
          "relations": [
            "block"
          ]
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": []
    },
    {
      "name": "settleChannel",
      "discriminator": [
        206,
        201,
        217,
        191,
        233,
        79,
        47,
        208
      ],
      "accounts": [
        {
          "name": "relayer",
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "usdcMint",
          "relations": [
            "config"
          ]
        },
        {
          "name": "provider",
          "writable": true
        },
        {
          "name": "bondVault",
          "writable": true,
          "relations": [
            "provider"
          ]
        },
        {
          "name": "model",
          "writable": true
        },
        {
          "name": "block",
          "writable": true,
          "relations": [
            "channel"
          ]
        },
        {
          "name": "channel",
          "writable": true
        },
        {
          "name": "channelVault",
          "writable": true
        },
        {
          "name": "claimMint",
          "writable": true,
          "relations": [
            "block"
          ]
        },
        {
          "name": "escrow",
          "writable": true,
          "relations": [
            "block"
          ]
        },
        {
          "name": "instructions",
          "address": "Sysvar1nstructions1111111111111111111111111"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "cumulative",
          "type": "u64"
        }
      ]
    },
    {
      "name": "topUpBond",
      "discriminator": [
        110,
        37,
        8,
        119,
        210,
        231,
        202,
        197
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "provider"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "usdcMint",
          "relations": [
            "config"
          ]
        },
        {
          "name": "provider",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  114,
                  111,
                  118,
                  105,
                  100,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "authority"
              }
            ]
          }
        },
        {
          "name": "bondVault",
          "writable": true,
          "relations": [
            "provider"
          ]
        },
        {
          "name": "authorityUsdc",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        }
      ]
    },
    {
      "name": "updateConfig",
      "discriminator": [
        29,
        158,
        252,
        191,
        10,
        83,
        219,
        99
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "params",
          "type": {
            "defined": {
              "name": "configParams"
            }
          }
        }
      ]
    },
    {
      "name": "updateModel",
      "discriminator": [
        76,
        230,
        44,
        16,
        103,
        83,
        24,
        73
      ],
      "accounts": [
        {
          "name": "developer",
          "signer": true,
          "relations": [
            "model"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "model",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "newDeveloper",
          "type": "pubkey"
        },
        {
          "name": "devShareBps",
          "type": "u16"
        }
      ]
    },
    {
      "name": "updateProvider",
      "discriminator": [
        52,
        208,
        141,
        191,
        164,
        54,
        108,
        150
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "provider"
          ]
        },
        {
          "name": "provider",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  114,
                  111,
                  118,
                  105,
                  100,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "authority"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "name",
          "type": {
            "option": "string"
          }
        },
        {
          "name": "endpoint",
          "type": {
            "option": "string"
          }
        },
        {
          "name": "receiptSigner",
          "type": {
            "option": "pubkey"
          }
        }
      ]
    },
    {
      "name": "verifyModel",
      "discriminator": [
        125,
        156,
        62,
        179,
        43,
        25,
        126,
        27
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "model",
          "writable": true
        }
      ],
      "args": [
        {
          "name": "verified",
          "type": "bool"
        }
      ]
    },
    {
      "name": "withdrawBond",
      "discriminator": [
        222,
        199,
        141,
        31,
        188,
        93,
        155,
        40
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "provider"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "usdcMint",
          "relations": [
            "config"
          ]
        },
        {
          "name": "provider",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  114,
                  111,
                  118,
                  105,
                  100,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "authority"
              }
            ]
          }
        },
        {
          "name": "bondVault",
          "writable": true,
          "relations": [
            "provider"
          ]
        },
        {
          "name": "authorityUsdc",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        }
      ]
    },
    {
      "name": "withdrawTreasury",
      "discriminator": [
        40,
        63,
        122,
        158,
        144,
        216,
        83,
        96
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  110,
                  102,
                  105,
                  103
                ]
              }
            ]
          }
        },
        {
          "name": "usdcMint",
          "relations": [
            "config"
          ]
        },
        {
          "name": "treasury",
          "writable": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "destination",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "bid",
      "discriminator": [
        143,
        246,
        48,
        245,
        42,
        145,
        180,
        88
      ]
    },
    {
      "name": "bidBook",
      "discriminator": [
        182,
        97,
        57,
        49,
        241,
        83,
        113,
        20
      ]
    },
    {
      "name": "block",
      "discriminator": [
        12,
        72,
        207,
        108,
        1,
        228,
        167,
        221
      ]
    },
    {
      "name": "channel",
      "discriminator": [
        49,
        159,
        99,
        106,
        220,
        87,
        219,
        88
      ]
    },
    {
      "name": "config",
      "discriminator": [
        155,
        12,
        170,
        224,
        30,
        250,
        204,
        130
      ]
    },
    {
      "name": "listing",
      "discriminator": [
        218,
        32,
        50,
        73,
        43,
        134,
        26,
        58
      ]
    },
    {
      "name": "modelEntry",
      "discriminator": [
        228,
        114,
        117,
        74,
        56,
        213,
        140,
        106
      ]
    },
    {
      "name": "provider",
      "discriminator": [
        164,
        180,
        71,
        17,
        75,
        216,
        80,
        195
      ]
    }
  ],
  "events": [
    {
      "name": "adminAccepted",
      "discriminator": [
        174,
        12,
        76,
        139,
        158,
        99,
        110,
        254
      ]
    },
    {
      "name": "adminProposed",
      "discriminator": [
        129,
        249,
        226,
        227,
        199,
        82,
        110,
        243
      ]
    },
    {
      "name": "auctionCleared",
      "discriminator": [
        14,
        162,
        105,
        210,
        219,
        36,
        142,
        160
      ]
    },
    {
      "name": "bidCommitted",
      "discriminator": [
        81,
        13,
        193,
        139,
        0,
        168,
        82,
        55
      ]
    },
    {
      "name": "bidRevealed",
      "discriminator": [
        227,
        144,
        125,
        229,
        28,
        109,
        18,
        209
      ]
    },
    {
      "name": "bidSettled",
      "discriminator": [
        234,
        32,
        141,
        114,
        0,
        102,
        0,
        139
      ]
    },
    {
      "name": "blockCancelled",
      "discriminator": [
        205,
        157,
        200,
        92,
        83,
        244,
        231,
        155
      ]
    },
    {
      "name": "blockClosed",
      "discriminator": [
        142,
        35,
        7,
        53,
        137,
        45,
        85,
        73
      ]
    },
    {
      "name": "blockListed",
      "discriminator": [
        66,
        110,
        218,
        177,
        22,
        104,
        235,
        76
      ]
    },
    {
      "name": "blockSettled",
      "discriminator": [
        5,
        6,
        241,
        58,
        120,
        223,
        42,
        68
      ]
    },
    {
      "name": "bondChanged",
      "discriminator": [
        182,
        171,
        105,
        8,
        232,
        86,
        149,
        135
      ]
    },
    {
      "name": "channelClosed",
      "discriminator": [
        119,
        198,
        23,
        254,
        216,
        124,
        84,
        16
      ]
    },
    {
      "name": "channelOpened",
      "discriminator": [
        253,
        213,
        255,
        96,
        31,
        188,
        47,
        170
      ]
    },
    {
      "name": "configUpdated",
      "discriminator": [
        40,
        241,
        230,
        122,
        11,
        19,
        198,
        194
      ]
    },
    {
      "name": "devFeesClaimed",
      "discriminator": [
        31,
        40,
        18,
        11,
        243,
        101,
        75,
        23
      ]
    },
    {
      "name": "missReported",
      "discriminator": [
        184,
        227,
        215,
        224,
        75,
        91,
        146,
        235
      ]
    },
    {
      "name": "modelRegistered",
      "discriminator": [
        220,
        196,
        19,
        71,
        42,
        237,
        219,
        138
      ]
    },
    {
      "name": "modelVerified",
      "discriminator": [
        112,
        189,
        237,
        141,
        92,
        31,
        146,
        186
      ]
    },
    {
      "name": "pauseSet",
      "discriminator": [
        175,
        57,
        198,
        136,
        192,
        66,
        204,
        73
      ]
    },
    {
      "name": "providerAttested",
      "discriminator": [
        26,
        179,
        105,
        215,
        141,
        123,
        157,
        59
      ]
    },
    {
      "name": "providerRegistered",
      "discriminator": [
        38,
        209,
        137,
        78,
        185,
        19,
        147,
        14
      ]
    },
    {
      "name": "refundClaimed",
      "discriminator": [
        136,
        64,
        242,
        99,
        4,
        244,
        208,
        130
      ]
    },
    {
      "name": "resaleFilled",
      "discriminator": [
        165,
        219,
        79,
        46,
        226,
        63,
        43,
        10
      ]
    },
    {
      "name": "resaleListed",
      "discriminator": [
        47,
        254,
        165,
        92,
        46,
        59,
        24,
        78
      ]
    },
    {
      "name": "treasuryWithdrawn",
      "discriminator": [
        143,
        181,
        157,
        169,
        87,
        155,
        170,
        46
      ]
    },
    {
      "name": "voucherSettled",
      "discriminator": [
        17,
        2,
        27,
        53,
        94,
        38,
        40,
        123
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "invalidBps",
      "msg": "A basis-point parameter is out of range"
    },
    {
      "code": 6001,
      "name": "advanceBelowFee",
      "msg": "The advance must be at least the primary fee, since the fee is paid out of it"
    },
    {
      "code": 6002,
      "name": "invalidDuration",
      "msg": "A duration parameter is negative or longer than the protocol allows"
    },
    {
      "code": 6003,
      "name": "overflow",
      "msg": "Arithmetic overflow"
    },
    {
      "code": 6004,
      "name": "stringTooLong",
      "msg": "String is too long"
    },
    {
      "code": 6005,
      "name": "modelHashMismatch",
      "msg": "Model id hash does not match the model id"
    },
    {
      "code": 6006,
      "name": "devShareTooHigh",
      "msg": "Developer share exceeds the protocol maximum"
    },
    {
      "code": 6007,
      "name": "bondTooSmall",
      "msg": "Bond is below the protocol minimum"
    },
    {
      "code": 6008,
      "name": "insufficientBond",
      "msg": "Not enough free bond for this block"
    },
    {
      "code": 6009,
      "name": "zeroAmount",
      "msg": "Amount must be greater than zero"
    },
    {
      "code": 6010,
      "name": "wrongBlockId",
      "msg": "Block id must equal the provider's next block id"
    },
    {
      "code": 6011,
      "name": "invalidSchedule",
      "msg": "Block schedule must satisfy now < commit_end < reveal_end <= window_start < window_end"
    },
    {
      "code": 6012,
      "name": "wrongBlockState",
      "msg": "The block is not in the required state"
    },
    {
      "code": 6013,
      "name": "commitClosed",
      "msg": "The commit phase has ended"
    },
    {
      "code": 6014,
      "name": "tooManyBids",
      "msg": "Too many bids on this block"
    },
    {
      "code": 6015,
      "name": "revealNotOpen",
      "msg": "The reveal phase has not started"
    },
    {
      "code": 6016,
      "name": "revealClosed",
      "msg": "The reveal phase has ended"
    },
    {
      "code": 6017,
      "name": "alreadyRevealed",
      "msg": "The bid is already revealed"
    },
    {
      "code": 6018,
      "name": "commitmentMismatch",
      "msg": "Revealed price, quantity and salt do not match the commitment"
    },
    {
      "code": 6019,
      "name": "belowReserve",
      "msg": "Bid price is below the reserve"
    },
    {
      "code": 6020,
      "name": "invalidQuantity",
      "msg": "Bid quantity is zero or larger than the block"
    },
    {
      "code": 6021,
      "name": "insufficientDeposit",
      "msg": "Deposit does not cover the revealed bid"
    },
    {
      "code": 6022,
      "name": "auctionNotOver",
      "msg": "The reveal phase has not ended"
    },
    {
      "code": 6023,
      "name": "clearDeadlinePassed",
      "msg": "The clearing deadline has passed; cancel the block instead"
    },
    {
      "code": 6024,
      "name": "cannotCancel",
      "msg": "The block cannot be cancelled now"
    },
    {
      "code": 6025,
      "name": "windowClosed",
      "msg": "The delivery window has ended"
    },
    {
      "code": 6026,
      "name": "windowNotOpen",
      "msg": "The delivery window has not started"
    },
    {
      "code": 6027,
      "name": "windowNotOver",
      "msg": "The settlement grace period has not ended"
    },
    {
      "code": 6028,
      "name": "graceOver",
      "msg": "The settlement grace period has ended"
    },
    {
      "code": 6029,
      "name": "channelClosing",
      "msg": "The channel is closing"
    },
    {
      "code": 6030,
      "name": "voucherNotNewer",
      "msg": "Voucher is not newer than the last settled voucher"
    },
    {
      "code": 6031,
      "name": "voucherExceedsDeposit",
      "msg": "Voucher exceeds the channel's deposit"
    },
    {
      "code": 6032,
      "name": "missingSignature",
      "msg": "Missing or malformed ed25519 signature instruction for the voucher"
    },
    {
      "code": 6033,
      "name": "wrongVoucherSigner",
      "msg": "The voucher was not signed by the channel signer"
    },
    {
      "code": 6034,
      "name": "wrongVoucherMessage",
      "msg": "The signed message is not this voucher"
    },
    {
      "code": 6035,
      "name": "channelNotClosable",
      "msg": "The channel cannot be closed yet"
    },
    {
      "code": 6036,
      "name": "refundPending",
      "msg": "Settle the missed-delivery refund before closing"
    },
    {
      "code": 6037,
      "name": "nothingToRefund",
      "msg": "Nothing to refund on this channel"
    },
    {
      "code": 6038,
      "name": "refundAlreadyPaid",
      "msg": "Refund already paid"
    },
    {
      "code": 6039,
      "name": "missExceedsBalance",
      "msg": "Miss report exceeds the channel's unserved balance"
    },
    {
      "code": 6040,
      "name": "listingTooSmall",
      "msg": "Listing has fewer tokens than requested"
    },
    {
      "code": 6041,
      "name": "priceAboveLimit",
      "msg": "Listing price is above the buyer's limit"
    },
    {
      "code": 6042,
      "name": "wrongAccount",
      "msg": "Account does not match the expected address"
    },
    {
      "code": 6043,
      "name": "invalidAttestation",
      "msg": "Probe or spot check counts are inconsistent"
    },
    {
      "code": 6044,
      "name": "notUpgradeAuthority",
      "msg": "Only the program's upgrade authority can initialize the protocol"
    },
    {
      "code": 6045,
      "name": "invalidMint",
      "msg": "The USDC mint is not the expected mint"
    },
    {
      "code": 6046,
      "name": "paused",
      "msg": "The protocol is paused"
    },
    {
      "code": 6047,
      "name": "notAdmin",
      "msg": "Only the admin can do this"
    },
    {
      "code": 6048,
      "name": "notPendingAdmin",
      "msg": "No admin transfer is pending for this key"
    },
    {
      "code": 6049,
      "name": "feeTooHigh",
      "msg": "A fee is above the protocol's hard cap"
    },
    {
      "code": 6050,
      "name": "depositBelowMinimum",
      "msg": "Deposit is below the minimum bid deposit"
    },
    {
      "code": 6051,
      "name": "treasuryReserved",
      "msg": "Withdrawal would take developer fees still owed"
    },
    {
      "code": 6052,
      "name": "nothingToClaim",
      "msg": "Nothing to claim"
    },
    {
      "code": 6053,
      "name": "blockNotClosable",
      "msg": "The block still has open bids, channels, listings or unclaimed refunds"
    }
  ],
  "types": [
    {
      "name": "adminAccepted",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "previous",
            "type": "pubkey"
          },
          {
            "name": "admin",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "adminProposed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "pendingAdmin",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "attestationInput",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "latencyMsSum",
            "type": "u64"
          },
          {
            "name": "latencySamples",
            "type": "u32"
          },
          {
            "name": "latencyMsMax",
            "type": "u32"
          },
          {
            "name": "probesOk",
            "type": "u32"
          },
          {
            "name": "probesTotal",
            "type": "u32"
          },
          {
            "name": "spotPassed",
            "type": "u32"
          },
          {
            "name": "spotFailed",
            "type": "u32"
          },
          {
            "name": "evidence",
            "docs": [
              "Hash of the attestor's raw measurement log for this batch."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          }
        ]
      }
    },
    {
      "name": "auctionCleared",
      "docs": [
        "One point on the CUSP Curve: a primary clearing price for a model and delivery month."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "block",
            "type": "pubkey"
          },
          {
            "name": "model",
            "type": "pubkey"
          },
          {
            "name": "deliveryMonth",
            "type": "u32"
          },
          {
            "name": "clearingPrice",
            "type": "u64"
          },
          {
            "name": "sold",
            "type": "u64"
          },
          {
            "name": "proceeds",
            "type": "u64"
          },
          {
            "name": "advanceToProvider",
            "type": "u64"
          },
          {
            "name": "fee",
            "type": "u64"
          },
          {
            "name": "devFee",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "bid",
      "docs": [
        "A sealed bid: a commitment and a USDC deposit until revealed."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "block",
            "type": "pubkey"
          },
          {
            "name": "bidder",
            "type": "pubkey"
          },
          {
            "name": "commitment",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "deposit",
            "type": "u64"
          },
          {
            "name": "price",
            "type": "u64"
          },
          {
            "name": "qty",
            "type": "u64"
          },
          {
            "name": "revealed",
            "type": "bool"
          },
          {
            "name": "committedAt",
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "bidBook",
      "docs": [
        "Revealed bids of one block, in reveal order. Clearing writes each allocation back."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "block",
            "type": "pubkey"
          },
          {
            "name": "entries",
            "type": {
              "vec": {
                "defined": {
                  "name": "bookEntry"
                }
              }
            }
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "bidCommitted",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "block",
            "type": "pubkey"
          },
          {
            "name": "bidder",
            "type": "pubkey"
          },
          {
            "name": "deposit",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "bidRevealed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "block",
            "type": "pubkey"
          },
          {
            "name": "bidder",
            "type": "pubkey"
          },
          {
            "name": "price",
            "type": "u64"
          },
          {
            "name": "qty",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "bidSettled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "block",
            "type": "pubkey"
          },
          {
            "name": "bidder",
            "type": "pubkey"
          },
          {
            "name": "claims",
            "type": "u64"
          },
          {
            "name": "paid",
            "type": "u64"
          },
          {
            "name": "refunded",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "block",
      "docs": [
        "One block of inference offered by a provider: a model, a token quantity, a delivery window and a throughput",
        "floor. Its claim mint is the SPL token series buyers hold."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "provider",
            "type": "pubkey"
          },
          {
            "name": "providerAuthority",
            "type": "pubkey"
          },
          {
            "name": "model",
            "type": "pubkey"
          },
          {
            "name": "blockId",
            "type": "u64"
          },
          {
            "name": "claimMint",
            "type": "pubkey"
          },
          {
            "name": "escrow",
            "docs": [
              "USDC token account owned by this block PDA: bid deposits, then the 70% held against delivery."
            ],
            "type": "pubkey"
          },
          {
            "name": "quantity",
            "type": "u64"
          },
          {
            "name": "reservePrice",
            "type": "u64"
          },
          {
            "name": "minTpm",
            "docs": [
              "Minimum throughput the provider guarantees, tokens per minute."
            ],
            "type": "u64"
          },
          {
            "name": "deliveryMonth",
            "docs": [
              "Delivery month label, YYYYMM."
            ],
            "type": "u32"
          },
          {
            "name": "commitEnd",
            "type": "i64"
          },
          {
            "name": "revealEnd",
            "type": "i64"
          },
          {
            "name": "windowStart",
            "type": "i64"
          },
          {
            "name": "windowEnd",
            "type": "i64"
          },
          {
            "name": "primaryFeeBps",
            "type": "u16"
          },
          {
            "name": "resaleFeeBps",
            "type": "u16"
          },
          {
            "name": "advanceBps",
            "type": "u16"
          },
          {
            "name": "bondBps",
            "type": "u16"
          },
          {
            "name": "penaltyBps",
            "type": "u16"
          },
          {
            "name": "channelDisputeSecs",
            "type": "i64"
          },
          {
            "name": "settleGraceSecs",
            "type": "i64"
          },
          {
            "name": "clearGraceSecs",
            "type": "i64"
          },
          {
            "name": "state",
            "type": {
              "defined": {
                "name": "blockState"
              }
            }
          },
          {
            "name": "bidsCommitted",
            "type": "u32"
          },
          {
            "name": "bidsRevealed",
            "type": "u32"
          },
          {
            "name": "bidsSettled",
            "type": "u32"
          },
          {
            "name": "clearingPrice",
            "type": "u64"
          },
          {
            "name": "sold",
            "type": "u64"
          },
          {
            "name": "proceeds",
            "type": "u64"
          },
          {
            "name": "advancePaid",
            "docs": [
              "Gross advance released at clearing, the primary fee included."
            ],
            "type": "u64"
          },
          {
            "name": "feePaid",
            "type": "u64"
          },
          {
            "name": "escrowReleased",
            "type": "u64"
          },
          {
            "name": "delivered",
            "type": "u64"
          },
          {
            "name": "missed",
            "type": "u64"
          },
          {
            "name": "expired",
            "type": "u64"
          },
          {
            "name": "bondLocked",
            "type": "u64"
          },
          {
            "name": "bondShortfall",
            "docs": [
              "Bond the provider could not lock at clearing, even after its advance was credited."
            ],
            "type": "u64"
          },
          {
            "name": "bondSlashed",
            "type": "u64"
          },
          {
            "name": "refundPool",
            "docs": [
              "USDC set aside at settlement for holders of missed tokens: refund at the clearing price plus penalty."
            ],
            "type": "u64"
          },
          {
            "name": "refundPart",
            "type": "u64"
          },
          {
            "name": "penaltyPart",
            "type": "u64"
          },
          {
            "name": "refundsPaid",
            "type": "u64"
          },
          {
            "name": "resaleVolume",
            "type": "u64"
          },
          {
            "name": "resaleUsdc",
            "type": "u64"
          },
          {
            "name": "lastResalePrice",
            "type": "u64"
          },
          {
            "name": "clearedAt",
            "type": "i64"
          },
          {
            "name": "settledAt",
            "type": "i64"
          },
          {
            "name": "openChannels",
            "type": "u32"
          },
          {
            "name": "openListings",
            "type": "u32"
          },
          {
            "name": "refundChannels",
            "type": "u32"
          },
          {
            "name": "refundsClaimed",
            "type": "u32"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "mintBump",
            "type": "u8"
          },
          {
            "name": "escrowBump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "blockCancelled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "block",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "blockClosed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "block",
            "type": "pubkey"
          },
          {
            "name": "dustToTreasury",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "blockListed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "block",
            "type": "pubkey"
          },
          {
            "name": "provider",
            "type": "pubkey"
          },
          {
            "name": "model",
            "type": "pubkey"
          },
          {
            "name": "quantity",
            "type": "u64"
          },
          {
            "name": "reservePrice",
            "type": "u64"
          },
          {
            "name": "deliveryMonth",
            "type": "u32"
          },
          {
            "name": "windowEnd",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "blockSettled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "block",
            "type": "pubkey"
          },
          {
            "name": "provider",
            "type": "pubkey"
          },
          {
            "name": "delivered",
            "type": "u64"
          },
          {
            "name": "missed",
            "type": "u64"
          },
          {
            "name": "expired",
            "type": "u64"
          },
          {
            "name": "slashed",
            "type": "u64"
          },
          {
            "name": "refundPool",
            "type": "u64"
          },
          {
            "name": "paidToProvider",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "blockState",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "bidding"
          },
          {
            "name": "cleared"
          },
          {
            "name": "settled"
          },
          {
            "name": "cancelled"
          }
        ]
      }
    },
    {
      "name": "bondChanged",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "provider",
            "type": "pubkey"
          },
          {
            "name": "bondTotal",
            "type": "u64"
          },
          {
            "name": "bondLocked",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "bookEntry",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "bidder",
            "type": "pubkey"
          },
          {
            "name": "price",
            "type": "u64"
          },
          {
            "name": "qty",
            "type": "u64"
          },
          {
            "name": "alloc",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "channel",
      "docs": [
        "A unidirectional payment channel of claim tokens from a buyer to the block's provider. The buyer's signer key",
        "signs cumulative vouchers off chain; anyone can settle the latest one, which burns that many claims and releases",
        "escrow to the provider."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "block",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "signer",
            "docs": [
              "Key that signs vouchers, often a session key held by the buyer's agent."
            ],
            "type": "pubkey"
          },
          {
            "name": "vault",
            "type": "pubkey"
          },
          {
            "name": "deposited",
            "type": "u64"
          },
          {
            "name": "settled",
            "docs": [
              "Cumulative tokens settled through vouchers."
            ],
            "type": "u64"
          },
          {
            "name": "missed",
            "docs": [
              "Tokens the verification service attested the provider failed to serve."
            ],
            "type": "u64"
          },
          {
            "name": "refundPaid",
            "type": "bool"
          },
          {
            "name": "closeRequestedAt",
            "type": "i64"
          },
          {
            "name": "openedAt",
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "vaultBump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "channelClosed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "channel",
            "type": "pubkey"
          },
          {
            "name": "returned",
            "type": "u64"
          },
          {
            "name": "burned",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "channelOpened",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "channel",
            "type": "pubkey"
          },
          {
            "name": "block",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "signer",
            "type": "pubkey"
          },
          {
            "name": "deposited",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "config",
      "docs": [
        "Protocol parameters. One per program, created once by the program's upgrade authority."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "docs": [
              "Governance key (a Squads multisig vault in production): parameters, roles, unpause, treasury."
            ],
            "type": "pubkey"
          },
          {
            "name": "pendingAdmin",
            "docs": [
              "Set by `propose_admin`; becomes admin once it signs `accept_admin`."
            ],
            "type": "pubkey"
          },
          {
            "name": "guardian",
            "docs": [
              "May pause the protocol in an emergency (only the admin can unpause)."
            ],
            "type": "pubkey"
          },
          {
            "name": "usdcMint",
            "type": "pubkey"
          },
          {
            "name": "treasury",
            "docs": [
              "USDC token account owned by this config PDA: protocol fees, plus model developers' fees until claimed."
            ],
            "type": "pubkey"
          },
          {
            "name": "feeRecipient",
            "docs": [
              "The only owner treasury withdrawals can be paid to."
            ],
            "type": "pubkey"
          },
          {
            "name": "attestor",
            "docs": [
              "The verification service: reports missed deliveries, latency, uptime and spot checks."
            ],
            "type": "pubkey"
          },
          {
            "name": "paused",
            "docs": [
              "While set, new positions and settlement are halted; exits (refunds, withdrawals, closes) stay open."
            ],
            "type": "bool"
          },
          {
            "name": "minBidDeposit",
            "docs": [
              "Smallest sealed-bid deposit, so the bid slots of a block cannot be filled for free."
            ],
            "type": "u64"
          },
          {
            "name": "devOwed",
            "docs": [
              "Developer fees held in the treasury until each developer claims them."
            ],
            "type": "u64"
          },
          {
            "name": "primaryFeeBps",
            "type": "u16"
          },
          {
            "name": "resaleFeeBps",
            "type": "u16"
          },
          {
            "name": "advanceBps",
            "docs": [
              "Share of sale proceeds released to the provider at clearing. The primary fee is paid out of it."
            ],
            "type": "u16"
          },
          {
            "name": "bondBps",
            "docs": [
              "Bond the provider must lock, as a share of proceeds."
            ],
            "type": "u16"
          },
          {
            "name": "penaltyBps",
            "docs": [
              "Penalty paid from the bond on missed tokens, as a share of their value at the clearing price."
            ],
            "type": "u16"
          },
          {
            "name": "maxDevShareBps",
            "docs": [
              "Upper bound on the share of fees a model's developer can receive."
            ],
            "type": "u16"
          },
          {
            "name": "minProviderBond",
            "type": "u64"
          },
          {
            "name": "channelDisputeSecs",
            "docs": [
              "After a buyer asks to close a channel, how long the provider has to settle its last voucher."
            ],
            "type": "i64"
          },
          {
            "name": "settleGraceSecs",
            "docs": [
              "After the delivery window ends, how long final vouchers and miss reports are accepted."
            ],
            "type": "i64"
          },
          {
            "name": "clearGraceSecs",
            "docs": [
              "After the reveal phase ends, how long anyone may clear before the block can be cancelled."
            ],
            "type": "i64"
          },
          {
            "name": "providers",
            "type": "u64"
          },
          {
            "name": "blocks",
            "type": "u64"
          },
          {
            "name": "models",
            "type": "u64"
          },
          {
            "name": "feesCollected",
            "type": "u64"
          },
          {
            "name": "devFeesPaid",
            "type": "u64"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "treasuryBump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "configParams",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "guardian",
            "type": "pubkey"
          },
          {
            "name": "attestor",
            "type": "pubkey"
          },
          {
            "name": "feeRecipient",
            "type": "pubkey"
          },
          {
            "name": "primaryFeeBps",
            "type": "u16"
          },
          {
            "name": "resaleFeeBps",
            "type": "u16"
          },
          {
            "name": "advanceBps",
            "type": "u16"
          },
          {
            "name": "bondBps",
            "type": "u16"
          },
          {
            "name": "penaltyBps",
            "type": "u16"
          },
          {
            "name": "maxDevShareBps",
            "type": "u16"
          },
          {
            "name": "minProviderBond",
            "type": "u64"
          },
          {
            "name": "minBidDeposit",
            "type": "u64"
          },
          {
            "name": "channelDisputeSecs",
            "type": "i64"
          },
          {
            "name": "settleGraceSecs",
            "type": "i64"
          },
          {
            "name": "clearGraceSecs",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "configUpdated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "devFeesClaimed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "model",
            "type": "pubkey"
          },
          {
            "name": "developer",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "listBlockParams",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "quantity",
            "type": "u64"
          },
          {
            "name": "reservePrice",
            "type": "u64"
          },
          {
            "name": "minTpm",
            "type": "u64"
          },
          {
            "name": "deliveryMonth",
            "type": "u32"
          },
          {
            "name": "commitEnd",
            "type": "i64"
          },
          {
            "name": "revealEnd",
            "type": "i64"
          },
          {
            "name": "windowStart",
            "type": "i64"
          },
          {
            "name": "windowEnd",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "listing",
      "docs": [
        "An offer on the resale board: claim tokens held by the listing PDA at a fixed price."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "block",
            "type": "pubkey"
          },
          {
            "name": "seller",
            "type": "pubkey"
          },
          {
            "name": "listingId",
            "type": "u64"
          },
          {
            "name": "vault",
            "type": "pubkey"
          },
          {
            "name": "price",
            "type": "u64"
          },
          {
            "name": "remaining",
            "type": "u64"
          },
          {
            "name": "sold",
            "type": "u64"
          },
          {
            "name": "listedAt",
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "vaultBump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "missReported",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "channel",
            "type": "pubkey"
          },
          {
            "name": "block",
            "type": "pubkey"
          },
          {
            "name": "provider",
            "type": "pubkey"
          },
          {
            "name": "tokens",
            "type": "u64"
          },
          {
            "name": "evidence",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          }
        ]
      }
    },
    {
      "name": "modelEntry",
      "docs": [
        "A model anyone can register, with the reference weights hash spot checks compare against and the developer",
        "address that receives a share of the fees its blocks generate."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "modelId",
            "type": "string"
          },
          {
            "name": "weightsHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "developer",
            "type": "pubkey"
          },
          {
            "name": "devShareBps",
            "type": "u16"
          },
          {
            "name": "verified",
            "docs": [
              "Set by the admin once the developer route is confirmed to belong to the model's developer. Unverified",
              "models pay no developer share, so registering someone else's model id earns nothing."
            ],
            "type": "bool"
          },
          {
            "name": "devOwed",
            "docs": [
              "Developer fees accrued and not yet claimed."
            ],
            "type": "u64"
          },
          {
            "name": "registrar",
            "type": "pubkey"
          },
          {
            "name": "blocks",
            "type": "u32"
          },
          {
            "name": "tokensSold",
            "type": "u64"
          },
          {
            "name": "tokensDelivered",
            "type": "u64"
          },
          {
            "name": "devEarned",
            "type": "u64"
          },
          {
            "name": "registeredAt",
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "modelRegistered",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "model",
            "type": "pubkey"
          },
          {
            "name": "modelId",
            "type": "string"
          },
          {
            "name": "developer",
            "type": "pubkey"
          },
          {
            "name": "devShareBps",
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "modelVerified",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "model",
            "type": "pubkey"
          },
          {
            "name": "verified",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "pauseSet",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "by",
            "type": "pubkey"
          },
          {
            "name": "paused",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "provider",
      "docs": [
        "A bonded inference provider. Registration is permissionless; the bond is the only gate."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "authority",
            "type": "pubkey"
          },
          {
            "name": "receiptSigner",
            "docs": [
              "ed25519 key the provider node signs per-request receipts with."
            ],
            "type": "pubkey"
          },
          {
            "name": "name",
            "type": "string"
          },
          {
            "name": "endpoint",
            "type": "string"
          },
          {
            "name": "bondVault",
            "type": "pubkey"
          },
          {
            "name": "bondTotal",
            "docs": [
              "USDC currently in the bond vault. Sale proceeds are credited here too (pull payments) and leave through",
              "`withdraw_bond` once free."
            ],
            "type": "u64"
          },
          {
            "name": "earned",
            "docs": [
              "Lifetime USDC credited from sales: advances, releases and settlement."
            ],
            "type": "u64"
          },
          {
            "name": "bondLocked",
            "docs": [
              "Part of the bond locked against live blocks."
            ],
            "type": "u64"
          },
          {
            "name": "bondSlashed",
            "type": "u64"
          },
          {
            "name": "nextBlockId",
            "type": "u64"
          },
          {
            "name": "blocksListed",
            "type": "u32"
          },
          {
            "name": "blocksSettled",
            "type": "u32"
          },
          {
            "name": "blocksSlashed",
            "type": "u32"
          },
          {
            "name": "blocksCancelled",
            "type": "u32"
          },
          {
            "name": "tokensSold",
            "type": "u64"
          },
          {
            "name": "tokensDelivered",
            "type": "u64"
          },
          {
            "name": "tokensMissed",
            "type": "u64"
          },
          {
            "name": "tokensExpired",
            "type": "u64"
          },
          {
            "name": "vouchersSettled",
            "type": "u64"
          },
          {
            "name": "latencyMsSum",
            "type": "u64"
          },
          {
            "name": "latencySamples",
            "type": "u64"
          },
          {
            "name": "latencyMsMax",
            "type": "u32"
          },
          {
            "name": "probesOk",
            "type": "u64"
          },
          {
            "name": "probesTotal",
            "type": "u64"
          },
          {
            "name": "spotChecksPassed",
            "type": "u32"
          },
          {
            "name": "spotChecksFailed",
            "type": "u32"
          },
          {
            "name": "scoreBps",
            "docs": [
              "Derived from the inputs above on every update; see `math::score_bps`."
            ],
            "type": "u16"
          },
          {
            "name": "registeredAt",
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "vaultBump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "providerAttested",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "provider",
            "type": "pubkey"
          },
          {
            "name": "latencySamples",
            "type": "u32"
          },
          {
            "name": "probesOk",
            "type": "u32"
          },
          {
            "name": "probesTotal",
            "type": "u32"
          },
          {
            "name": "spotPassed",
            "type": "u32"
          },
          {
            "name": "spotFailed",
            "type": "u32"
          },
          {
            "name": "scoreBps",
            "type": "u16"
          },
          {
            "name": "evidence",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          }
        ]
      }
    },
    {
      "name": "providerRegistered",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "provider",
            "type": "pubkey"
          },
          {
            "name": "authority",
            "type": "pubkey"
          },
          {
            "name": "bond",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "refundClaimed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "channel",
            "type": "pubkey"
          },
          {
            "name": "owner",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "resaleFilled",
      "docs": [
        "One point on the CUSP Curve: a resale trade."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "listing",
            "type": "pubkey"
          },
          {
            "name": "block",
            "type": "pubkey"
          },
          {
            "name": "buyer",
            "type": "pubkey"
          },
          {
            "name": "seller",
            "type": "pubkey"
          },
          {
            "name": "qty",
            "type": "u64"
          },
          {
            "name": "price",
            "type": "u64"
          },
          {
            "name": "cost",
            "type": "u64"
          },
          {
            "name": "fee",
            "type": "u64"
          },
          {
            "name": "devFee",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "resaleListed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "listing",
            "type": "pubkey"
          },
          {
            "name": "block",
            "type": "pubkey"
          },
          {
            "name": "seller",
            "type": "pubkey"
          },
          {
            "name": "qty",
            "type": "u64"
          },
          {
            "name": "price",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "treasuryWithdrawn",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "destination",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "voucherSettled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "channel",
            "type": "pubkey"
          },
          {
            "name": "block",
            "type": "pubkey"
          },
          {
            "name": "cumulative",
            "type": "u64"
          },
          {
            "name": "delivered",
            "type": "u64"
          },
          {
            "name": "escrowReleased",
            "type": "u64"
          }
        ]
      }
    }
  ]
};
