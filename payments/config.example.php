<?php
/**
 * Copy this to summit-pay/config.php ON THE GODADDY HOSTING, outside public_html, and fill in the
 * four values marked PASTE. Never put the real file in the repo (.gitignore blocks config.php).
 */
return [
    // From the iPOSpays merchant portal (README, "Where each key comes from").
    'IPOSPAYS_API_KEY' => 'PASTE',
    'IPOSPAYS_SECRET_KEY' => 'PASTE',
    'IPOSPAYS_ECOM_TOKEN' => 'PASTE',
    // The terminal's TPN, from the iPOSpays portal. Kept here rather than in the public repo.
    'IPOSPAYS_TPN' => 'PASTE',

    // What the card is charged: this share of the price. 10 = the 10% deposit, 100 = the full price.
    'DEPOSIT_PERCENT' => 10,

    // Where renters come back to, and the only sites allowed to call this from a browser.
    'SITE_URL' => 'https://summit4312.com',
    'ALLOWED_ORIGINS' => ['https://summit4312.com', 'https://www.summit4312.com'],

    // Production iPOSpays. The sandbox is the same with .tech in place of .com.
    'IPOSPAYS_AUTH_URL' => 'https://auth.ipospays.com/v1/authenticate-token',
    'IPOSPAYS_PAYMENT_URL' => 'https://payment.ipospays.com/api/v3/external-payment-transaction',
    'IPOSPAYS_QUERY_URL' => 'https://api.ipospays.com/v1/queryPaymentStatus',

    // true only while setting up: an error answer then includes iPOSpays' exact message. Set back to false after.
    'DEBUG' => false,
];
