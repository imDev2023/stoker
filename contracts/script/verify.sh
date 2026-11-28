#!/usr/bin/env bash
# Verifies the source of every contract of a published deployment on the chain's explorer (#251, ADR 0030:
# the site links the verified source wherever it says the contracts are unaudited), then asks the explorer
# whether each one is verified, since its answer to a submission is not the result.
#
#   script/verify.sh <chain>                       the nine contracts of packages/evm/deployments/<chain id>.json
#   script/verify.sh <chain> <address> <path:Name> one more contract (a coin, a Creator Lock)
#   VERIFY_BY=explorer script/verify.sh ...         the explorer's own route alone, where forge's is known to fail
#
# Blockscout finds the constructor's arguments itself. Robinhood Chain's own explorer (4663) has refused
# forge's route before (a Cloudflare page, 2026-09-10): the `blockscout-verify` skill has the browser route,
# and docs/runbooks/evm-mainnet.md says when to use it. It costs nothing on either chain.
set -euo pipefail
cd "$(dirname "$0")/.."

chain=${1:?"usage: script/verify.sh <chain> [<address> <path:Name>]"}
config="script/config/$chain.json"
chain_id=$(jq -r .chainId "$config")
explorer=$(jq -r .explorer "$config")
record="../packages/evm/deployments/$chain_id.json"

verified() { # verified <address>: whether the explorer holds its verified source
  curl -fsS -m 20 "$explorer/api/v2/smart-contracts/$1" 2>/dev/null | jq -e '.is_verified == true' >/dev/null 2>&1
}

# The explorer must answer this client at all, asked about a contract every chain's file names. Robinhood
# Chain's own (4663) answers the status query itself with a challenge page (HTTP 403 on 2026-11-28, the review
# of #285), and then forge's submission and this script's reading of the result both fail: it would wait five
# minutes a contract and say NOT verified nine times, whatever the explorer holds.
if ! curl -fsS -m 20 "$explorer/api/v2/smart-contracts/$(jq -r .poolManager "$config")" 2>/dev/null \
  | jq -e 'has("is_verified")' >/dev/null 2>&1; then
  echo "the explorer's API does not answer this client with a contract's record (a challenge page, or it is down):" >&2
  echo "nothing can be submitted or read from here. Use the blockscout-verify skill's browser route, which" >&2
  echo "submits each source and reads its is_verified in a browser (docs/runbooks/evm-mainnet.md, section 4)." >&2
  exit 3
fi

# Two routes, tried in turn for each contract, one contract at a time (testnet 46630, 2026-11-28: of nine
# submissions sent together the explorer verified three and dropped six with no word, and sent again one by one
# it took all but the factory's). First forge's route, the explorer's Etherscan-shaped API. Then the explorer's
# own route, the one its web form posts to, with the very input forge would send: it verified the factory within
# a minute where forge's route had answered "Fail - Unable to verify" twice for the same input.
by_forge() { # by_forge <address> <path:Name>
  forge verify-contract "$1" "$2" --verifier blockscout --verifier-url "$explorer/api/" --chain-id "$chain_id" \
    >/dev/null 2>&1 || true
}

by_the_explorer() { # by_the_explorer <address> <path:Name>
  local name=${2##*:} artifact input
  artifact="out/$(basename "${2%%:*}")/$name.json"
  input=$(mktemp)
  forge verify-contract --show-standard-json-input "$1" "$2" > "$input" 2>/dev/null || { rm -f "$input"; return 0; }
  curl -sS -m 120 -o /dev/null -X POST \
    "$explorer/api/v2/smart-contracts/$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')/verification/via/standard-input" \
    -F "compiler_version=v$(jq -r .metadata.compiler.version "$artifact")" -F "contract_name=$name" \
    -F "license_type=none" -F "autodetect_constructor_args=true" -F "files[0]=@$input;type=application/json" \
    2>/dev/null || true
  rm -f "$input"
}

wait_for() { # wait_for <address> <seconds>: whether the explorer holds the source within that long
  local waited=0
  while [ "$waited" -lt "$2" ]; do
    if verified "$1"; then return 0; fi
    sleep 10; waited=$((waited + 10))
  done
  verified "$1"
}

if [ $# -ge 3 ]; then
  targets=("$2 $3")
else
  [ -f "$record" ] || { echo "no published deployment: $record" >&2; exit 1; }
  a() { jq -r ".contracts.$1" "$record"; }
  targets=(
    "$(a keys) src/StokerKeys.sol:StokerKeys"
    "$(a registry) src/QuoteRegistry.sol:QuoteRegistry"
    "$(a distributor) src/Distributor.sol:Distributor"
    "$(a taxVault) src/TaxVault.sol:TaxVault"
    "$(a factory) src/StokerFactory.sol:StokerFactory"
    "$(a hook) src/StokerHook.sol:StokerHook"
    "$(a burnDestination) src/destinations/BurnDestination.sol:BurnDestination"
    "$(a liquidityDestination) src/destinations/LiquidityDestination.sol:LiquidityDestination"
    "$(a holdersDestination) src/destinations/HoldersDestination.sol:HoldersDestination"
  )
fi

# The explorer's answer to a submission is not the result: each contract is asked about until it is verified,
# two minutes after forge's route and three after the explorer's own.
failed=0
for t in "${targets[@]}"; do
  address=${t%% *}
  path_name=${t#* }
  name=${t##*:}
  if verified "$address"; then
    echo "verified already: $name $explorer/address/$address?tab=contract"
    continue
  fi
  if [ "${VERIFY_BY:-}" != explorer ]; then
    by_forge "$address" "$path_name"
    if wait_for "$address" 120; then
      echo "verified: $name $explorer/address/$address?tab=contract"
      continue
    fi
  fi
  by_the_explorer "$address" "$path_name"
  if wait_for "$address" 180; then
    echo "verified, by the explorer's own route: $name $explorer/address/$address?tab=contract"
  else
    echo "NOT verified: $name $address" >&2
    failed=1
  fi
done
exit "$failed"
