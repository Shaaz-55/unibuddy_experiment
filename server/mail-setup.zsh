#!/bin/zsh
set -eu
umask 077
read 'sender?Google Workspace sender address: '
read -s 'password?Google app password (hidden): '
printf '\n'
export UB_SENDER="$sender" UB_PASS="$password"
node --input-type=module <<'JS'
import {readFile,writeFile,rename} from 'node:fs/promises'
import {homedir} from 'node:os'
import {z} from 'zod'
import nodemailer from 'nodemailer'
const user=z.email().parse(process.env.UB_SENDER)
const pass=process.env.UB_PASS.replace(/ /g,'')
if(!/^[a-zA-Z0-9]{16}$/.test(pass))throw Error('Expected a 16 character app password')
const path=homedir()+'/.unibuddy/api.env'
const old=await readFile(path,'utf8')
const smtp=nodemailer.createTransport({host:'smtp.gmail.com',port:465,secure:true,auth:{user,pass},connectionTimeout:10000})
try{await smtp.verify()}catch{console.error('SMTP verification failed. Check account policy and network.');process.exit(1)}
await writeFile(path+'.tmp',old.replace(/^SMTP_USER=.*$/m,'SMTP_USER='+user).replace(/^SMTP_PASS=.*$/m,'SMTP_PASS='+pass),{flag:'wx',mode:0o600})
await rename(path+'.tmp',path)
console.log('SMTP verified and saved. Restart the API.')
JS
