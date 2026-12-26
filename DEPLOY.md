# Put SunCMA on Render

`render.yaml` describes everything Render has to create: the app, a PostgreSQL 17 database, and the private connection between them. Nothing is billed until you press **Apply** in step 3.

## What it costs

Prices from [render.com/pricing](https://render.com/pricing), checked 26 December 2026. Check them again before you apply.

| Item | Size | Per month |
| --- | --- | --- |
| App | 512 MB | $7 |
| Database | 256 MB | $6 |
| Database storage | 1 GB, grows by itself when nearly full | $0.30 per GB |
| **Total to start** | | **about $13.30** |

## Before you start

- A GitHub account holding this code in a **private** repository.
- A [Render](https://render.com) account with a payment method.
- **The region.** It is set to `virginia` because the sample receipt and the demo store are in the eastern US. For another place, change `region` in `render.yaml` in **both** spots to `ohio`, `oregon`, `frankfurt` or `singapore`. It can't be changed once created.

## Steps

1. **Put the code on GitHub.** `render.yaml` must be at the top level of the repository.
2. In the Render dashboard choose **New → Blueprint**, connect GitHub, and pick the repository.
3. Render asks for these values. They create your store and its first manager. Then press **Apply**.

   | Setting | What to type |
   | --- | --- |
   | `SETUP_STORE_NAME` | The store's name, as it should print on receipts |
   | `SETUP_TIMEZONE` | The store's time zone, such as `America/New_York` |
   | `SETUP_MACHINES` | Machine names in number order, separated by commas: `Atlas,Nova,Orbit` |
   | `SETUP_USERNAME` | The manager's sign-in name |
   | `SETUP_FIRST_NAME`, `SETUP_LAST_NAME` | The manager's name |
   | `SETUP_PASSWORD` | A new password, at least 10 characters. Don't reuse the demo one |
   | `SETUP_PIN` | 4 digits, used to approve redemptions. Don't use the demo PIN |

4. When the app shows **Live**, open its `https://….onrender.com` address, sign in, and open the first period.
5. In the app's **Environment** page on Render, delete `SETUP_PASSWORD` and `SETUP_PIN`. They are only read while the database has no store.

If the first deploy fails, open its log. A rejected setting is named there, such as "The manager's PIN must be 4 digits". Correct it under **Environment** and deploy again.

## Phones and tablets

Open the same address in the phone's browser and choose **Add to Home Screen**. In the Android or iOS app, type the address as the server when signing in. The live camera works because Render serves the site over HTTPS.

## Afterwards

- **Updates:** every push to the repository's main branch deploys by itself. New database changes are applied on start.
- **Backups:** on paid databases Render can restore to any moment in the last 3 days (Hobby workspace) or 7 days (Pro). Download an export from the database's **Recovery** page now and then, and keep it somewhere else.
- **Trying it for free:** set both `plan` lines to `free`, and remove `diskSizeGB` and `storageAutoscalingEnabled`. A free app sleeps after 15 minutes, and a free database has no backups and expires after 30 days, so never use it for real money.
- **Size:** in tests with the memory capped at 512 MB, 16 large photos sent four at a time peaked at 370 MB. A scan took about 8 to 12 seconds on half a processor, and photos sent together wait their turn. `1c-2g` ($25) is the next size up if scanning feels slow.
