# Emails

The source of the waitlist and beta emails sent through Brevo. Brevo holds the live copy: after changing a file here,
paste it into the template's HTML editor in Brevo (Templates → the template → Edit), or the change goes nowhere.

| File | Brevo template | Subject | Sent when |
|---|---|---|---|
| `waitlist-confirm.html` | #3 Double opt-in confirmation | Confirm your place on the Reloom waitlist | Someone submits the waitlist form (the "Reloom beta waitlist" form's double opt-in email) |
| `waitlist-confirmed.html` | #1 Final confirmation | You’re on the Reloom waitlist | They click the confirmation link (the form's final confirmation email) |
| `beta-invitation.html` | #5 Reloom beta invitation | Your invitation to the Reloom private beta | A contact is added to the "Reloom beta invited" list (#3), by the "Reloom beta invitation" automation |

The three share one layout: the site's palette (`src/styles/global.css`), light and dark, with the R icon from
`https://reloomapp.com/apple-touch-icon.png`. Brevo fills in `{{ doubleoptin }}`, `{{ unsubscribe }}` and
`{{ contact.EMAIL }}` when it sends.

## Inviting someone to the beta

1. Admit their email address in the app at `/admin/beta`.
2. In Brevo, go to CRM → Lists → **Reloom beta waitlist**, tick the person's checkbox (use Search to find them),
   click **Add to a list(s)** above the table, and choose **Reloom beta invited**. Also tick **Remove also the
   contacts from this list Reloom beta waitlist**, so the waitlist list shows only the people still waiting.
   The automation sends the invitation within a few minutes, once per contact.

Both lists are in the **Reloom beta** folder. The form and the automation refer to the lists by ID (#2 and #3), not
by folder, so the folder's name can change freely.

The invitation's button opens `https://my.reloomapp.com`, so invite no one until production is live.
