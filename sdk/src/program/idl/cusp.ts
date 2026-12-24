/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/cusp.json`.
 */
export type Cusp = {
  "address": "84DvD6Dz8e9JZFkGRassg9Bh1vL6t46bmM4ACBedFscE",
  "metadata": {
    "name": "cusp",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "CUSP program v2: provider identity, stake, posted prices, evidence roots, scores and open-model developer vaults for an open AI inference marketplace."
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
      "name": "addReceiptKey",
      "discriminator": [
        12,
        15,
        150,
        197,
        91,
        120,
        127,
        187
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
          "name": "key",
          "docs": [
            "The receipt key signs too, so nobody can squat another node's key (one key belongs to one provider)."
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
          "name": "receiptKey",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  114,
                  107,
                  101,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "key"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "addStake",
      "discriminator": [
        58,
        135,
        189,
        105,
        160,
        120,
        165,
        224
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
          "name": "stakeVault",
          "docs": [
            "The provider's own vault: its mint is the provider's stake mint."
          ],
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
          "name": "usdcMint"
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
      "name": "allowStakeMint",
      "discriminator": [
        112,
        101,
        184,
        114,
        102,
        47,
        183,
        244
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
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
          "name": "mint"
        },
        {
          "name": "stakeMint",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  116,
                  97,
                  107,
                  101,
                  95,
                  109,
                  105,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "mint"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "anchorEpoch",
      "discriminator": [
        131,
        49,
        50,
        98,
        248,
        205,
        21,
        238
      ],
      "accounts": [
        {
          "name": "poster",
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
          "name": "anchor",
          "writable": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "kind",
          "type": {
            "defined": {
              "name": "anchorKind"
            }
          }
        },
        {
          "name": "epoch",
          "type": "u64"
        },
        {
          "name": "root",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "leavesHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "uri",
          "type": "string"
        },
        {
          "name": "count",
          "type": "u32"
        }
      ]
    },
    {
      "name": "attestModelClaim",
      "discriminator": [
        236,
        226,
        5,
        33,
        94,
        76,
        254,
        244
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
                "kind": "account",
                "path": "model.manifestRoot",
                "account": "modelEntry"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "payout",
          "type": "pubkey"
        },
        {
          "name": "royaltyBps",
          "type": "u16"
        },
        {
          "name": "evidenceHash",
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
      "name": "challengeModelClaim",
      "discriminator": [
        240,
        249,
        7,
        209,
        119,
        92,
        71,
        66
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
                "kind": "account",
                "path": "model.manifestRoot",
                "account": "modelEntry"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "evidenceHash",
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
      "name": "closeOffer",
      "discriminator": [
        191,
        72,
        67,
        35,
        239,
        209,
        97,
        132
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
        },
        {
          "name": "offer",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  111,
                  102,
                  102,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "authority"
              },
              {
                "kind": "account",
                "path": "offer.manifestRoot",
                "account": "offer"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "correctModel",
      "discriminator": [
        52,
        81,
        93,
        102,
        120,
        54,
        97,
        222
      ],
      "accounts": [
        {
          "name": "claimVerifier",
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
                "kind": "account",
                "path": "model.manifestRoot",
                "account": "modelEntry"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "args",
          "type": {
            "defined": {
              "name": "registerModelArgs"
            }
          }
        }
      ]
    },
    {
      "name": "disallowStakeMint",
      "discriminator": [
        163,
        175,
        136,
        222,
        12,
        19,
        237,
        166
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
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
          "name": "stakeMint",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  116,
                  97,
                  107,
                  101,
                  95,
                  109,
                  105,
                  110,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "stakeMint.mint",
                "account": "stakeMint"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "distributePool",
      "discriminator": [
        197,
        192,
        111,
        171,
        18,
        223,
        180,
        86
      ],
      "accounts": [
        {
          "name": "operator",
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
          "name": "anchor",
          "docs": [
            "The usage root the shares were computed from."
          ]
        },
        {
          "name": "pool",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  111,
                  111,
                  108
                ]
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "relations": [
            "pool"
          ]
        },
        {
          "name": "usdcMint",
          "relations": [
            "config"
          ]
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "epoch",
          "type": "u64"
        },
        {
          "name": "total",
          "type": "u64"
        },
        {
          "name": "entries",
          "type": {
            "vec": {
              "defined": {
                "name": "fundEntry"
              }
            }
          }
        }
      ]
    },
    {
      "name": "finalizeModelClaim",
      "discriminator": [
        227,
        132,
        44,
        173,
        194,
        47,
        126,
        73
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
                "kind": "account",
                "path": "model.manifestRoot",
                "account": "modelEntry"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "fundDevVaults",
      "discriminator": [
        183,
        166,
        136,
        194,
        172,
        176,
        255,
        50
      ],
      "accounts": [
        {
          "name": "operator",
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
          "name": "anchor",
          "docs": [
            "The day's usage root; the amounts must be checkable against its leaves."
          ],
          "writable": true
        },
        {
          "name": "source",
          "docs": [
            "CUSP's settlement vault (a USDC account the operator controls)."
          ],
          "writable": true
        },
        {
          "name": "usdcMint",
          "relations": [
            "config"
          ]
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "epoch",
          "type": "u64"
        },
        {
          "name": "total",
          "type": "u64"
        },
        {
          "name": "entries",
          "type": {
            "vec": {
              "defined": {
                "name": "fundEntry"
              }
            }
          }
        }
      ]
    },
    {
      "name": "initConfig",
      "docs": [
        "Signed by the program's upgrade authority. Sets the admin, every role and the parameters, and creates the",
        "open-weights pool."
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
          "name": "programData",
          "docs": [
            "This program's ProgramData account (upgradeable loader), read by hand in `upgrade_authority`."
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
          "name": "usdcMint"
        },
        {
          "name": "pool",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  111,
                  111,
                  108
                ]
              }
            ]
          }
        },
        {
          "name": "poolVault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  111,
                  111,
                  108,
                  95,
                  117,
                  115,
                  100,
                  99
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
          "name": "roles",
          "type": {
            "defined": {
              "name": "roles"
            }
          }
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
      "name": "postScore",
      "discriminator": [
        127,
        223,
        222,
        154,
        161,
        111,
        88,
        150
      ],
      "accounts": [
        {
          "name": "payer",
          "writable": true,
          "signer": true
        },
        {
          "name": "anchor"
        },
        {
          "name": "stats",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  116,
                  97,
                  116,
                  115
                ]
              },
              {
                "kind": "arg",
                "path": "leaf.provider"
              },
              {
                "kind": "arg",
                "path": "leaf.manifestRoot"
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
          "name": "epoch",
          "type": "u64"
        },
        {
          "name": "leaf",
          "type": {
            "defined": {
              "name": "scoreLeaf"
            }
          }
        },
        {
          "name": "proof",
          "type": {
            "vec": {
              "array": [
                "u8",
                32
              ]
            }
          }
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
          "name": "payer",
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
                "path": "args.manifestRoot"
              }
            ]
          }
        },
        {
          "name": "devVault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  100,
                  101,
                  118,
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "arg",
                "path": "args.manifestRoot"
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  100,
                  101,
                  118,
                  118,
                  97,
                  117,
                  108,
                  116,
                  95,
                  117,
                  115,
                  100,
                  99
                ]
              },
              {
                "kind": "arg",
                "path": "args.manifestRoot"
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
          "name": "args",
          "type": {
            "defined": {
              "name": "registerModelArgs"
            }
          }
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
          "name": "stakeVault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  115,
                  116,
                  97,
                  107,
                  101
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
          "name": "authorityUsdc",
          "writable": true
        },
        {
          "name": "usdcMint"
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
          "name": "manifestUri",
          "type": "string"
        },
        {
          "name": "manifestHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "stake",
          "type": "u64"
        }
      ]
    },
    {
      "name": "removeReceiptKey",
      "discriminator": [
        158,
        50,
        100,
        96,
        72,
        58,
        123,
        153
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
          "name": "receiptKey",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  114,
                  107,
                  101,
                  121
                ]
              },
              {
                "kind": "account",
                "path": "receiptKey"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "requestUnstake",
      "discriminator": [
        44,
        154,
        110,
        253,
        160,
        202,
        54,
        34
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
          "name": "stakeVault",
          "docs": [
            "The provider's own vault: its mint is the provider's stake mint."
          ],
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
          "name": "usdcMint"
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
      "name": "resolveModelClaim",
      "discriminator": [
        19,
        132,
        158,
        173,
        120,
        137,
        99,
        77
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
                "kind": "account",
                "path": "model.manifestRoot",
                "account": "modelEntry"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "upholdClaim",
          "type": "bool"
        }
      ]
    },
    {
      "name": "setLeg2Channel",
      "discriminator": [
        144,
        5,
        38,
        212,
        33,
        90,
        7,
        224
      ],
      "accounts": [
        {
          "name": "operator",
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
                "path": "provider.authority",
                "account": "provider"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "channel",
          "type": "pubkey"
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
      "name": "setProviderStatus",
      "discriminator": [
        55,
        181,
        28,
        62,
        63,
        65,
        48,
        141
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
                "path": "provider.authority",
                "account": "provider"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "status",
          "type": {
            "defined": {
              "name": "providerStatus"
            }
          }
        },
        {
          "name": "reasonHash",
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
      "name": "setRole",
      "discriminator": [
        77,
        78,
        62,
        233,
        192,
        61,
        199,
        190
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
          "name": "role",
          "type": {
            "defined": {
              "name": "role"
            }
          }
        },
        {
          "name": "slot",
          "type": "u8"
        },
        {
          "name": "key",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "setRoyalty",
      "discriminator": [
        72,
        35,
        170,
        162,
        47,
        13,
        86,
        7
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
                "kind": "account",
                "path": "model.manifestRoot",
                "account": "modelEntry"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "royaltyBps",
          "type": "u16"
        }
      ]
    },
    {
      "name": "setUsdcMint",
      "discriminator": [
        134,
        188,
        41,
        199,
        126,
        105,
        241,
        157
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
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
        },
        {
          "name": "usdcMint"
        },
        {
          "name": "pool",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  111,
                  111,
                  108
                ]
              }
            ]
          }
        },
        {
          "name": "poolVault",
          "docs": [
            "The pool's vault for the new mint, at `[\"pool_usdc\", mint]` (the first mint's vault is `[\"pool_usdc\"]`)."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  111,
                  111,
                  108,
                  95,
                  117,
                  115,
                  100,
                  99
                ]
              },
              {
                "kind": "account",
                "path": "usdcMint"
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
      "args": []
    },
    {
      "name": "sweepUnclaimed",
      "discriminator": [
        64,
        168,
        221,
        224,
        42,
        216,
        138,
        144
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
          "name": "model",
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
                "kind": "account",
                "path": "model.manifestRoot",
                "account": "modelEntry"
              }
            ]
          }
        },
        {
          "name": "devVault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  100,
                  101,
                  118,
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "model.manifestRoot",
                "account": "modelEntry"
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "relations": [
            "devVault"
          ]
        },
        {
          "name": "destination",
          "docs": [
            "Withdrawals: any USDC account the payout chooses. Sweeps: the pool vault."
          ],
          "writable": true
        },
        {
          "name": "pool",
          "docs": [
            "Sweeps credit the pool's books."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  111,
                  111,
                  108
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
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": []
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
          "name": "manifestUri",
          "type": {
            "option": "string"
          }
        },
        {
          "name": "manifestHash",
          "type": {
            "option": {
              "array": [
                "u8",
                32
              ]
            }
          }
        },
        {
          "name": "agentAsset",
          "type": {
            "option": "pubkey"
          }
        }
      ]
    },
    {
      "name": "upsertOffer",
      "discriminator": [
        152,
        61,
        109,
        224,
        151,
        124,
        33,
        215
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
          "docs": [
            "Offers exist only for registered model builds."
          ],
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
                "path": "manifestRoot"
              }
            ]
          }
        },
        {
          "name": "offer",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  111,
                  102,
                  102,
                  101,
                  114
                ]
              },
              {
                "kind": "account",
                "path": "authority"
              },
              {
                "kind": "arg",
                "path": "manifestRoot"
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
          "name": "manifestRoot",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "terms",
          "type": {
            "defined": {
              "name": "offerTerms"
            }
          }
        }
      ]
    },
    {
      "name": "withdrawRoyalty",
      "discriminator": [
        205,
        93,
        10,
        10,
        48,
        197,
        1,
        85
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
          "name": "model",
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
                "kind": "account",
                "path": "model.manifestRoot",
                "account": "modelEntry"
              }
            ]
          }
        },
        {
          "name": "devVault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  100,
                  101,
                  118,
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "model.manifestRoot",
                "account": "modelEntry"
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "relations": [
            "devVault"
          ]
        },
        {
          "name": "destination",
          "docs": [
            "Withdrawals: any USDC account the payout chooses. Sweeps: the pool vault."
          ],
          "writable": true
        },
        {
          "name": "pool",
          "docs": [
            "Sweeps credit the pool's books."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  111,
                  111,
                  108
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
      "name": "withdrawStake",
      "discriminator": [
        153,
        8,
        22,
        138,
        105,
        176,
        87,
        66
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
          "name": "stakeVault",
          "docs": [
            "The provider's own vault: its mint is the provider's stake mint."
          ],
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
          "name": "usdcMint"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": []
    }
  ],
  "accounts": [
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
      "name": "devVault",
      "discriminator": [
        45,
        191,
        51,
        163,
        222,
        84,
        38,
        127
      ]
    },
    {
      "name": "epochAnchor",
      "discriminator": [
        107,
        152,
        187,
        23,
        162,
        199,
        106,
        134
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
      "name": "offer",
      "discriminator": [
        215,
        88,
        60,
        71,
        170,
        162,
        73,
        229
      ]
    },
    {
      "name": "openWeightsPool",
      "discriminator": [
        185,
        199,
        25,
        85,
        30,
        213,
        136,
        92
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
    },
    {
      "name": "providerModelStats",
      "discriminator": [
        169,
        138,
        164,
        21,
        29,
        113,
        105,
        71
      ]
    },
    {
      "name": "receiptKey",
      "discriminator": [
        226,
        151,
        40,
        13,
        221,
        247,
        64,
        237
      ]
    },
    {
      "name": "stakeMint",
      "discriminator": [
        11,
        109,
        108,
        81,
        110,
        171,
        173,
        56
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
      "name": "devVaultsFunded",
      "discriminator": [
        48,
        123,
        109,
        94,
        132,
        234,
        83,
        57
      ]
    },
    {
      "name": "epochAnchored",
      "discriminator": [
        156,
        148,
        117,
        159,
        216,
        213,
        110,
        225
      ]
    },
    {
      "name": "leg2ChannelSet",
      "discriminator": [
        183,
        194,
        254,
        22,
        242,
        201,
        106,
        60
      ]
    },
    {
      "name": "modelClaimChanged",
      "discriminator": [
        71,
        56,
        215,
        13,
        125,
        183,
        143,
        158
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
      "name": "modelUpdated",
      "discriminator": [
        176,
        73,
        246,
        100,
        211,
        248,
        16,
        248
      ]
    },
    {
      "name": "offerUpserted",
      "discriminator": [
        137,
        27,
        246,
        141,
        248,
        34,
        218,
        113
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
      "name": "providerStatusSet",
      "discriminator": [
        243,
        219,
        29,
        21,
        7,
        23,
        182,
        235
      ]
    },
    {
      "name": "providerUpdated",
      "discriminator": [
        143,
        4,
        27,
        180,
        122,
        208,
        164,
        136
      ]
    },
    {
      "name": "receiptKeyAdded",
      "discriminator": [
        84,
        144,
        155,
        207,
        229,
        227,
        169,
        211
      ]
    },
    {
      "name": "receiptKeyRemoved",
      "discriminator": [
        29,
        250,
        37,
        198,
        227,
        242,
        39,
        83
      ]
    },
    {
      "name": "roleSet",
      "discriminator": [
        188,
        56,
        139,
        81,
        114,
        65,
        108,
        196
      ]
    },
    {
      "name": "royaltyWithdrawn",
      "discriminator": [
        249,
        95,
        108,
        136,
        213,
        222,
        144,
        85
      ]
    },
    {
      "name": "scorePosted",
      "discriminator": [
        173,
        57,
        108,
        20,
        7,
        200,
        83,
        59
      ]
    },
    {
      "name": "stakeChanged",
      "discriminator": [
        242,
        117,
        195,
        222,
        185,
        209,
        114,
        219
      ]
    },
    {
      "name": "stakeMintSet",
      "discriminator": [
        64,
        100,
        108,
        203,
        171,
        52,
        84,
        59
      ]
    },
    {
      "name": "unclaimedSwept",
      "discriminator": [
        20,
        92,
        19,
        237,
        135,
        103,
        255,
        168
      ]
    },
    {
      "name": "usdcMintSet",
      "discriminator": [
        137,
        117,
        60,
        203,
        56,
        235,
        80,
        73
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
      "name": "feeTooHigh",
      "msg": "A fee or share is above the protocol cap"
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
      "name": "invalidString",
      "msg": "String is empty or too long"
    },
    {
      "code": 6005,
      "name": "invalidSlug",
      "msg": "Model id must be lowercase author/slug"
    },
    {
      "code": 6006,
      "name": "zeroAmount",
      "msg": "Amount must be greater than zero"
    },
    {
      "code": 6007,
      "name": "wrongAccount",
      "msg": "Account does not match the expected one"
    },
    {
      "code": 6008,
      "name": "mintInUse",
      "msg": "The settlement mint can change only before any provider, model or pool money exists"
    },
    {
      "code": 6009,
      "name": "invalidMint",
      "msg": "The settlement mint must have 6 decimals and match the config"
    },
    {
      "code": 6010,
      "name": "notUpgradeAuthority",
      "msg": "Only the program's upgrade authority can initialize the config"
    },
    {
      "code": 6011,
      "name": "notAdmin",
      "msg": "Only the admin can do this"
    },
    {
      "code": 6012,
      "name": "notPendingAdmin",
      "msg": "Only the pending admin can accept"
    },
    {
      "code": 6013,
      "name": "notPauser",
      "msg": "Only the admin or the pauser can pause"
    },
    {
      "code": 6014,
      "name": "notOperator",
      "msg": "Only the operator can do this"
    },
    {
      "code": 6015,
      "name": "notAttestor",
      "msg": "Only an attestor can do this"
    },
    {
      "code": 6016,
      "name": "notClaimVerifier",
      "msg": "Only the claim verifier can do this"
    },
    {
      "code": 6017,
      "name": "notProvider",
      "msg": "Only the provider authority can do this"
    },
    {
      "code": 6018,
      "name": "notPayout",
      "msg": "Only the claimed payout key can do this"
    },
    {
      "code": 6019,
      "name": "invalidRoleSlot",
      "msg": "Role slot out of range"
    },
    {
      "code": 6020,
      "name": "paused",
      "msg": "The protocol is paused"
    },
    {
      "code": 6021,
      "name": "stakeTooSmall",
      "msg": "Stake is below the protocol minimum"
    },
    {
      "code": 6022,
      "name": "insufficientStake",
      "msg": "Not enough stake"
    },
    {
      "code": 6023,
      "name": "nothingUnbonding",
      "msg": "Nothing is unbonding"
    },
    {
      "code": 6024,
      "name": "stillUnbonding",
      "msg": "The unbonding period has not ended"
    },
    {
      "code": 6025,
      "name": "tooManyReceiptKeys",
      "msg": "The provider already holds the most receipt keys allowed"
    },
    {
      "code": 6026,
      "name": "providerClosed",
      "msg": "The provider is suspended or exiting"
    },
    {
      "code": 6027,
      "name": "invalidStatus",
      "msg": "Attestors cannot set this status"
    },
    {
      "code": 6028,
      "name": "invalidOffer",
      "msg": "Offer terms are invalid"
    },
    {
      "code": 6029,
      "name": "offerClosed",
      "msg": "The offer is already closed"
    },
    {
      "code": 6030,
      "name": "invalidLicence",
      "msg": "Licence class out of range"
    },
    {
      "code": 6031,
      "name": "wrongClaimState",
      "msg": "The model's claim is not in the required state"
    },
    {
      "code": 6032,
      "name": "royaltyTooHigh",
      "msg": "Royalty is above the configured maximum"
    },
    {
      "code": 6033,
      "name": "challengeWindowOpen",
      "msg": "The claim challenge window has not ended"
    },
    {
      "code": 6034,
      "name": "challengeWindowClosed",
      "msg": "The claim challenge window has ended"
    },
    {
      "code": 6035,
      "name": "nothingToSweep",
      "msg": "Nothing to sweep yet"
    },
    {
      "code": 6036,
      "name": "insufficientVault",
      "msg": "Not enough in the vault"
    },
    {
      "code": 6037,
      "name": "epochNotOver",
      "msg": "The epoch has not ended yet"
    },
    {
      "code": 6038,
      "name": "invalidProof",
      "msg": "Merkle proof does not match the anchored root"
    },
    {
      "code": 6039,
      "name": "proofTooLong",
      "msg": "Merkle proof is too long"
    },
    {
      "code": 6040,
      "name": "invalidScore",
      "msg": "A score component is above 10000 bps"
    },
    {
      "code": 6041,
      "name": "staleScore",
      "msg": "A newer score is already posted"
    },
    {
      "code": 6042,
      "name": "wrongAnchorKind",
      "msg": "Anchor kind does not match"
    },
    {
      "code": 6043,
      "name": "totalMismatch",
      "msg": "Entries do not sum to the declared total"
    },
    {
      "code": 6044,
      "name": "entryAccountsMismatch",
      "msg": "Every entry needs its vault accounts, in order"
    },
    {
      "code": 6045,
      "name": "alreadyFunded",
      "msg": "This vault is already funded for this epoch"
    },
    {
      "code": 6046,
      "name": "tooManyEntries",
      "msg": "Too many entries"
    },
    {
      "code": 6047,
      "name": "notClaimed",
      "msg": "Pool payouts go only to claimed models"
    },
    {
      "code": 6048,
      "name": "missingSignature",
      "msg": "No ed25519 signature instruction precedes this one"
    },
    {
      "code": 6049,
      "name": "batchMismatch",
      "msg": "Signature count does not match"
    },
    {
      "code": 6050,
      "name": "wrongSigner",
      "msg": "Signature is by the wrong key"
    },
    {
      "code": 6051,
      "name": "wrongMessage",
      "msg": "Signed message does not match"
    }
  ],
  "types": [
    {
      "name": "accrual",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "period",
            "type": "u64"
          },
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    },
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
      "name": "anchorKind",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "receipts"
          },
          {
            "name": "usage"
          },
          {
            "name": "score"
          }
        ]
      }
    },
    {
      "name": "claimState",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "unclaimed"
          },
          {
            "name": "pending"
          },
          {
            "name": "challenged"
          },
          {
            "name": "claimed"
          }
        ]
      }
    },
    {
      "name": "config",
      "docs": [
        "Protocol parameters and roles. One per program, created once by the program's upgrade authority."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "docs": [
              "Governance key (a multisig vault before mainnet): parameters, roles, unpause, claim disputes."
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
            "name": "operator",
            "docs": [
              "CUSP's gateway operator: anchors receipt and usage roots, funds developer vaults, records leg-2 channels."
            ],
            "type": "pubkey"
          },
          {
            "name": "attestors",
            "docs": [
              "The verifier's keys: anchor score roots and set provider status. An unused slot is the default key."
            ],
            "type": {
              "array": [
                "pubkey",
                3
              ]
            }
          },
          {
            "name": "claimVerifier",
            "docs": [
              "Checks `cusp.json` in a model's Hugging Face repo and attests developer claims."
            ],
            "type": "pubkey"
          },
          {
            "name": "pauser",
            "docs": [
              "May pause the protocol. Only the admin unpauses."
            ],
            "type": "pubkey"
          },
          {
            "name": "usdcMint",
            "type": "pubkey"
          },
          {
            "name": "feeBps",
            "docs": [
              "CUSP fee on every request, in bps (shown on endpoint prices; collected off this program, in the hub)."
            ],
            "type": "u16"
          },
          {
            "name": "devShareBps",
            "docs": [
              "Default model-developer share of every request, in bps, funded daily into developer vaults."
            ],
            "type": "u16"
          },
          {
            "name": "maxRoyaltyBps",
            "docs": [
              "Most a claimed developer may add as a royalty, in bps."
            ],
            "type": "u16"
          },
          {
            "name": "minStake",
            "docs": [
              "Smallest stake a provider must keep to stay listed."
            ],
            "type": "u64"
          },
          {
            "name": "unbondingSecs",
            "docs": [
              "Wait between `request_unstake` and `withdraw_stake`."
            ],
            "type": "i64"
          },
          {
            "name": "claimWindowSecs",
            "docs": [
              "Challenge window after a developer claim is attested; also the informational challenge window of anchors."
            ],
            "type": "i64"
          },
          {
            "name": "unclaimedSweepSecs",
            "docs": [
              "Accruals unclaimed this long may be swept into the open-weights pool."
            ],
            "type": "i64"
          },
          {
            "name": "paused",
            "type": "bool"
          },
          {
            "name": "providers",
            "type": "u64"
          },
          {
            "name": "models",
            "type": "u64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "configParams",
      "docs": [
        "Economic and timing parameters. Changing them never touches roles."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "feeBps",
            "type": "u16"
          },
          {
            "name": "devShareBps",
            "type": "u16"
          },
          {
            "name": "maxRoyaltyBps",
            "type": "u16"
          },
          {
            "name": "minStake",
            "type": "u64"
          },
          {
            "name": "unbondingSecs",
            "type": "i64"
          },
          {
            "name": "claimWindowSecs",
            "type": "i64"
          },
          {
            "name": "unclaimedSweepSecs",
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
      "name": "devVault",
      "docs": [
        "Escrow of the developer share for one model build. Its USDC sits in `vault`, a token account owned by this PDA."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "manifestRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "vault",
            "type": "pubkey"
          },
          {
            "name": "accrued",
            "type": "u64"
          },
          {
            "name": "withdrawn",
            "type": "u64"
          },
          {
            "name": "swept",
            "type": "u64"
          },
          {
            "name": "aged",
            "docs": [
              "Accruals at least `unclaimed_sweep_secs` old and not yet swept."
            ],
            "type": "u64"
          },
          {
            "name": "bucketSecs",
            "docs": [
              "Bucket length of the accrual ring, fixed when the vault is created."
            ],
            "type": "i64"
          },
          {
            "name": "ring",
            "type": {
              "array": [
                {
                  "defined": {
                    "name": "accrual"
                  }
                },
                13
              ]
            }
          },
          {
            "name": "lastFundedEpoch",
            "docs": [
              "Last usage epoch funded into this vault by `fund_dev_vaults`; each epoch funds a vault at most once."
            ],
            "type": "u64"
          },
          {
            "name": "lastPoolEpoch",
            "docs": [
              "Last usage epoch paid into this vault from the open-weights pool; at most once per epoch too."
            ],
            "type": "u64"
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
      "name": "devVaultsFunded",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "epoch",
            "type": "u64"
          },
          {
            "name": "total",
            "type": "u64"
          },
          {
            "name": "entries",
            "type": "u32"
          },
          {
            "name": "fromPool",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "epochAnchor",
      "docs": [
        "An evidence root. Immutable once posted."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "kind",
            "type": {
              "defined": {
                "name": "anchorKind"
              }
            }
          },
          {
            "name": "epoch",
            "type": "u64"
          },
          {
            "name": "root",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "leavesHash",
            "docs": [
              "sha256 of the published leaf file."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "uri",
            "type": "string"
          },
          {
            "name": "count",
            "type": "u32"
          },
          {
            "name": "postedAt",
            "type": "i64"
          },
          {
            "name": "challengeUntil",
            "type": "i64"
          },
          {
            "name": "poster",
            "type": "pubkey"
          },
          {
            "name": "funded",
            "docs": [
              "Usage anchors: total moved into developer vaults against this root."
            ],
            "type": "u64"
          },
          {
            "name": "bump",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "epochAnchored",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "kind",
            "type": {
              "defined": {
                "name": "anchorKind"
              }
            }
          },
          {
            "name": "epoch",
            "type": "u64"
          },
          {
            "name": "root",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "count",
            "type": "u32"
          },
          {
            "name": "poster",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "fundEntry",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "manifestRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "leg2ChannelSet",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "provider",
            "type": "pubkey"
          },
          {
            "name": "channel",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "modelClaim",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "state",
            "type": {
              "defined": {
                "name": "claimState"
              }
            }
          },
          {
            "name": "payout",
            "type": "pubkey"
          },
          {
            "name": "royaltyBps",
            "type": "u16"
          },
          {
            "name": "claimedAt",
            "docs": [
              "When the claim was attested."
            ],
            "type": "i64"
          },
          {
            "name": "challengeUntil",
            "type": "i64"
          },
          {
            "name": "evidenceHash",
            "docs": [
              "sha256 of the signed `cusp.json` and the Hugging Face commit it was read at."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "challenger",
            "type": "pubkey"
          },
          {
            "name": "challengeHash",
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
      "name": "modelClaimChanged",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "manifestRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "state",
            "type": {
              "defined": {
                "name": "claimState"
              }
            }
          },
          {
            "name": "payout",
            "type": "pubkey"
          },
          {
            "name": "royaltyBps",
            "type": "u16"
          },
          {
            "name": "challengeUntil",
            "type": "i64"
          },
          {
            "name": "by",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "modelEntry",
      "docs": [
        "One model build, keyed by its manifest root (the Merkle root over every pinned file of a Hugging Face repo at a",
        "commit), so renames never move money."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "manifestRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "slug",
            "docs": [
              "CUSP model id, `author/slug`, lowercase."
            ],
            "type": "string"
          },
          {
            "name": "hfRepo",
            "docs": [
              "Hugging Face repo, `Org/Name`."
            ],
            "type": "string"
          },
          {
            "name": "hfCommit",
            "docs": [
              "Git commit of the repo the manifest was pinned at (20-byte sha1)."
            ],
            "type": {
              "array": [
                "u8",
                20
              ]
            }
          },
          {
            "name": "weightsRoot",
            "docs": [
              "Root over the weight files only."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "licenceClass",
            "type": "u8"
          },
          {
            "name": "quantization",
            "type": "string"
          },
          {
            "name": "baseManifest",
            "docs": [
              "The base build this one was quantized or derived from, or all zeros."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "claim",
            "type": {
              "defined": {
                "name": "modelClaim"
              }
            }
          },
          {
            "name": "registeredBy",
            "type": "pubkey"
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
            "name": "manifestRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "slug",
            "type": "string"
          },
          {
            "name": "baseManifest",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "registeredBy",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "modelUpdated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "manifestRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "slug",
            "type": "string"
          },
          {
            "name": "baseManifest",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "by",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "offer",
      "docs": [
        "A provider's posted prices for one model build. Every change bumps `version`, and the gateway bills at the",
        "version the receipt names."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "provider",
            "type": "pubkey"
          },
          {
            "name": "manifestRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "priceIn",
            "type": "u64"
          },
          {
            "name": "priceOut",
            "type": "u64"
          },
          {
            "name": "priceCached",
            "type": "u64"
          },
          {
            "name": "contextLength",
            "type": "u32"
          },
          {
            "name": "maxOutput",
            "type": "u32"
          },
          {
            "name": "quantization",
            "type": "string"
          },
          {
            "name": "flags",
            "type": "u32"
          },
          {
            "name": "version",
            "type": "u32"
          },
          {
            "name": "active",
            "type": "bool"
          },
          {
            "name": "updatedAt",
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
      "name": "offerTerms",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "priceIn",
            "docs": [
              "Micro-USDC per 1M input tokens."
            ],
            "type": "u64"
          },
          {
            "name": "priceOut",
            "docs": [
              "Micro-USDC per 1M output tokens."
            ],
            "type": "u64"
          },
          {
            "name": "priceCached",
            "docs": [
              "Micro-USDC per 1M cached input tokens; at most `price_in`."
            ],
            "type": "u64"
          },
          {
            "name": "contextLength",
            "type": "u32"
          },
          {
            "name": "maxOutput",
            "type": "u32"
          },
          {
            "name": "quantization",
            "type": "string"
          },
          {
            "name": "flags",
            "docs": [
              "`OFFER_TOOLS | OFFER_JSON | OFFER_REASONING | OFFER_STREAMING`."
            ],
            "type": "u32"
          }
        ]
      }
    },
    {
      "name": "offerUpserted",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "provider",
            "type": "pubkey"
          },
          {
            "name": "manifestRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "version",
            "type": "u32"
          },
          {
            "name": "priceIn",
            "type": "u64"
          },
          {
            "name": "priceOut",
            "type": "u64"
          },
          {
            "name": "priceCached",
            "type": "u64"
          },
          {
            "name": "active",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "openWeightsPool",
      "docs": [
        "The open-weights pool: unclaimed developer funds swept after `unclaimed_sweep_secs`, paid to claimed developers",
        "in proportion to independent-buyer usage."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "vault",
            "type": "pubkey"
          },
          {
            "name": "received",
            "type": "u64"
          },
          {
            "name": "paid",
            "type": "u64"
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
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "authority",
            "type": "pubkey"
          },
          {
            "name": "name",
            "type": "string"
          },
          {
            "name": "manifestUri",
            "docs": [
              "Where the node's `/.well-known/cusp-node.json` (or an equivalent manifest) is published."
            ],
            "type": "string"
          },
          {
            "name": "manifestHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "status",
            "type": {
              "defined": {
                "name": "providerStatus"
              }
            }
          },
          {
            "name": "statusReason",
            "docs": [
              "sha256 of the attestor's published reason for the last status change."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "statusAt",
            "type": "i64"
          },
          {
            "name": "stakeVault",
            "docs": [
              "Token account owned by this PDA holding `stake + unbonding_amount`."
            ],
            "type": "pubkey"
          },
          {
            "name": "stake",
            "type": "u64"
          },
          {
            "name": "unbondingAmount",
            "type": "u64"
          },
          {
            "name": "unbondingAt",
            "docs": [
              "When `unbonding_amount` becomes withdrawable."
            ],
            "type": "i64"
          },
          {
            "name": "agentAsset",
            "docs": [
              "Optional 8004 agent asset mirroring this provider."
            ],
            "type": "pubkey"
          },
          {
            "name": "leg2Channel",
            "docs": [
              "The CUSP-funded leg-2 payment channel paying this provider, recorded by the operator."
            ],
            "type": "pubkey"
          },
          {
            "name": "receiptKeys",
            "type": "u8"
          },
          {
            "name": "offers",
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
      "name": "providerModelStats",
      "docs": [
        "The latest posted score of one provider for one model build."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "provider",
            "type": "pubkey"
          },
          {
            "name": "manifestRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "scoreBps",
            "type": "u16"
          },
          {
            "name": "rBps",
            "type": "u16"
          },
          {
            "name": "vBps",
            "type": "u16"
          },
          {
            "name": "lBps",
            "type": "u16"
          },
          {
            "name": "tBps",
            "type": "u16"
          },
          {
            "name": "nEffective",
            "type": "u32"
          },
          {
            "name": "epoch",
            "docs": [
              "Score epoch (unix day) of these values."
            ],
            "type": "u64"
          },
          {
            "name": "lastFaultEpoch",
            "docs": [
              "Last epoch whose score was zero (the fault gate was closed)."
            ],
            "type": "u64"
          },
          {
            "name": "updates",
            "type": "u32"
          },
          {
            "name": "bump",
            "type": "u8"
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
            "name": "authority",
            "type": "pubkey"
          },
          {
            "name": "name",
            "type": "string"
          },
          {
            "name": "stake",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "providerStatus",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "registered"
          },
          {
            "name": "probation"
          },
          {
            "name": "active"
          },
          {
            "name": "suspended"
          },
          {
            "name": "exiting"
          }
        ]
      }
    },
    {
      "name": "providerStatusSet",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "provider",
            "type": "pubkey"
          },
          {
            "name": "status",
            "type": {
              "defined": {
                "name": "providerStatus"
              }
            }
          },
          {
            "name": "reasonHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "by",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "providerUpdated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "authority",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "receiptKey",
      "docs": [
        "One PDA per receipt key, so a key can sign receipts for only one provider."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "provider",
            "docs": [
              "The provider authority this key signs for."
            ],
            "type": "pubkey"
          },
          {
            "name": "key",
            "type": "pubkey"
          },
          {
            "name": "addedAt",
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
      "name": "receiptKeyAdded",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "provider",
            "type": "pubkey"
          },
          {
            "name": "key",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "receiptKeyRemoved",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "provider",
            "type": "pubkey"
          },
          {
            "name": "key",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "registerModelArgs",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "manifestRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "slug",
            "type": "string"
          },
          {
            "name": "hfRepo",
            "type": "string"
          },
          {
            "name": "hfCommit",
            "type": {
              "array": [
                "u8",
                20
              ]
            }
          },
          {
            "name": "weightsRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "licenceClass",
            "type": "u8"
          },
          {
            "name": "quantization",
            "type": "string"
          },
          {
            "name": "baseManifest",
            "docs": [
              "The base build of a quantized or derived build, or all zeros."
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
      "name": "role",
      "type": {
        "kind": "enum",
        "variants": [
          {
            "name": "operator"
          },
          {
            "name": "attestor"
          },
          {
            "name": "claimVerifier"
          },
          {
            "name": "pauser"
          }
        ]
      }
    },
    {
      "name": "roleSet",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "role",
            "type": {
              "defined": {
                "name": "role"
              }
            }
          },
          {
            "name": "slot",
            "type": "u8"
          },
          {
            "name": "key",
            "type": "pubkey"
          },
          {
            "name": "by",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "roles",
      "docs": [
        "The keys holding each role. Set at initialization, then one at a time with `set_role`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "operator",
            "type": "pubkey"
          },
          {
            "name": "attestors",
            "type": {
              "array": [
                "pubkey",
                3
              ]
            }
          },
          {
            "name": "claimVerifier",
            "type": "pubkey"
          },
          {
            "name": "pauser",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "royaltyWithdrawn",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "manifestRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "payout",
            "type": "pubkey"
          },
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
      "name": "scoreLeaf",
      "docs": [
        "One score leaf: the verifier's daily score for (provider, model build)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "provider",
            "docs": [
              "Provider authority."
            ],
            "type": "pubkey"
          },
          {
            "name": "manifestRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "scoreBps",
            "type": "u16"
          },
          {
            "name": "rBps",
            "type": "u16"
          },
          {
            "name": "vBps",
            "type": "u16"
          },
          {
            "name": "lBps",
            "type": "u16"
          },
          {
            "name": "tBps",
            "type": "u16"
          },
          {
            "name": "nEffective",
            "type": "u32"
          }
        ]
      }
    },
    {
      "name": "scorePosted",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "provider",
            "type": "pubkey"
          },
          {
            "name": "manifestRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "epoch",
            "type": "u64"
          },
          {
            "name": "scoreBps",
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "stakeChanged",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "provider",
            "type": "pubkey"
          },
          {
            "name": "stake",
            "type": "u64"
          },
          {
            "name": "unbondingAmount",
            "type": "u64"
          },
          {
            "name": "unbondingAt",
            "type": "i64"
          },
          {
            "name": "status",
            "type": {
              "defined": {
                "name": "providerStatus"
              }
            }
          }
        ]
      }
    },
    {
      "name": "stakeMint",
      "docs": [
        "A mint providers may stake in besides the settlement mint (`Config.usdc_mint`): a 1:1 USD stablecoin with 6",
        "decimals, such as Circle's USDC beside CUSP's devnet test USDC. A provider picks its stake mint at registration;",
        "its stake vault keeps that mint for good."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "addedAt",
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
      "name": "stakeMintSet",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "allowed",
            "type": "bool"
          },
          {
            "name": "by",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "unclaimedSwept",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "manifestRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "usdcMintSet",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "poolVault",
            "type": "pubkey"
          },
          {
            "name": "by",
            "type": "pubkey"
          }
        ]
      }
    }
  ]
};
